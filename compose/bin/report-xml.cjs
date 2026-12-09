// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {writeXmlJson} = require('./xml-report/json.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {startFamilyDeclaration, observeFamilyEffect, familyWarnings} = require('./xml-family-report.cjs');
const {correlateBrowserEvidence, readXmlBrowserEvidence, browserEffects} = require('./xml-browser-evidence.cjs');
const {createHash} = require('node:crypto');
const {layoutEvents, layoutDecisions, layoutLimitations, countsAsLayoutCoverage} = require('./xml-report/layout/index.cjs');
const {BLOG_CONFIGURATION_ROUTE, WARM_REQUEST_SUFFIX, XML_REQUEST_METADATA} = require('./xml-report/regex.cjs');
const {assertSourcePath, readSources} = require('./xml-report/source-files.cjs');
const {writeXmlPages} = require('./report-views/xml.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const callbackKey = ({subject, method, phase}) => hash(JSON.stringify([subject, method, phase]));
const ADDED_SCOPE_REASON = 'Used in a store or website scope that was not present when collection started; its XML origin in that scope is unmeasured.';
const CHANGED_VALUE_REASON = 'Read after its stored value changed during collection; the XML origin of the new value is unmeasured.';
const CACHE_READ_REASON = 'Read from configuration without confirmed XML provenance in the cache.';
const sameCode = (left, right) => left.toLowerCase() === right.toLowerCase();
const leavesUnder = (configs, read) => [...configs.keys()].filter(leaf => read === '' || leaf === read || leaf.startsWith(`${read}/`));
// The supported config declarations (by path in `configs`) that can supply a value read under `read` in a
// store or website added during collection. Like Magento's fallback, the scope takes its own declaration,
// else its website's value, else the default one; store and website codes compare case-insensitively.
// A run-start parent normally supplies its run-start origin. An ambiguous cached read can still use XML
// that was shadowed when the run started.
// An unknown code or website widens the candidates, so nothing is credited wrongly.
function addedScopeOrigins(manifest, configs, read, scope, excludedLeaves, ambiguousLeaves) {
    const startCodes = type => Object.values(manifest.scopes?.[type] || {});
    const startCode = (type, code) => startCodes(type).find(start => sameCode(start, code));
    const startOrigins = (type, code, leaf) => {
        const key = type === 'default' ? 'default/' + leaf : `${type}/${code}/${leaf}`;
        const origin = manifest.origins?.[key];
        if (origin) return [origin];
        return ambiguousLeaves.has(leaf) ? [...valueOrigins(manifest, configs, [leaf], {type, code})] : [];
    };
    // The leaf's XML declarations for an added scope; with an unknown code, for any
    // scope of the type that did not exist when collection started.
    const addedDeclarations = (type, code, leaf) => (configs.get(leaf) || []).filter(item => item.declaredScope.type === type
        && (code === undefined ? !startCode(type, item.declaredScope.code) : sameCode(item.declaredScope.code, code))).map(item => item.id);
    // An added scope's own declaration ends the fallback when its code is known;
    // otherwise its parent can supply the value as well.
    const addedLevel = (type, code, leaf, parent) => {
        const own = addedDeclarations(type, code, leaf);
        return code !== undefined && own.length ? own : [...own, ...parent()];
    };
    const defaultLevel = leaf => startOrigins('default', '', leaf);
    // A run-start website supplies its resolved run-start origin; an added one its own declaration, else default.
    const websiteLevel = (code, leaf) => {
        const start = code === undefined ? undefined : startCode('websites', code);
        return start !== undefined ? startOrigins('websites', start, leaf) : addedLevel('websites', code, leaf, () => defaultLevel(leaf));
    };
    // A store's website; when it is unknown, any run-start website or an added one.
    const storeParent = leaf => scope.website !== undefined ? websiteLevel(scope.website, leaf)
        : [...startCodes('websites').flatMap(code => websiteLevel(code, leaf)), ...websiteLevel(undefined, leaf)];
    return new Set(leavesUnder(configs, read).filter(leaf => !excludedLeaves.has(leaf)).flatMap(leaf => scope.type === 'websites'
        ? addedLevel('websites', scope.code, leaf, () => defaultLevel(leaf))
        : addedLevel('stores', scope.code, leaf, () => storeParent(leaf))));
}
// A run-start scope's original XML declaration, or the declarations along its fallback
// chain that can be exposed when an external override is removed.
function valueOrigins(manifest, configs, leaves, scope) {
    const startId = (type, code) => Object.entries(manifest.scopes?.[type] || {}).find(([id, start]) => id === code || sameCode(start, code))?.[0];
    const chain = [['default', '']];
    if (scope.type === 'websites') chain.push(['websites', manifest.scopes?.websites?.[startId('websites', scope.code)]]);
    if (scope.type === 'stores') {
        const store = startId('stores', scope.code);
        chain.push(['websites', manifest.scopes?.websites?.[manifest.storeWebsites?.[store]]], ['stores', manifest.scopes?.stores?.[store]]);
    }
    const inChain = item => chain.some(([type, code]) => item.declaredScope.type === type
        && (type === 'default' || code === undefined || sameCode(item.declaredScope.code, code)));
    const prefix = scope.type === 'default' ? 'default/' : `${scope.type}/${scope.code}/`;
    return new Set(leaves.flatMap(leaf => {
        const origin = manifest.origins?.[prefix + leaf];
        return origin ? [origin] : (configs.get(leaf) || []).filter(inChain).map(item => item.id);
    }));
}
function pluginCallback(item, area, key) {
    assert.equal(item?.family, 'plugins');
    const outcome = item.areas[area];
    assert.equal(outcome?.status, 'eligible', 'Plugin evidence for an ineligible area');
    const callback = outcome.callbacks[key];
    assert.ok(callback, 'Plugin evidence for an unknown callback');
    return {outcome, callback};
}
const cases = new Set(['baseline', 'preference-resolution', 'observer-dispatch', 'default-read', 'backend-reads', 'store-alias-read', 'website-read', 'store-read', 'store-inherits-website',
    'store-inherits-default', 'website-inherits-default', 'database-override', 'value-reads', 'subtree-read',
    'missing-read', 'warmup-only']);
const diFamilies = {
    'virtual-types': {key: 'virtualTypes', title: 'Virtual type usage', event: 'virtual-type-resolved', action: 'resolved'},
    arguments: {key: 'arguments', title: 'Constructor argument usage', event: 'argument-applied', action: 'applied'},
    lifecycles: {key: 'lifecycles', title: 'Object lifetime usage', event: 'lifetime-applied', action: 'applied'},
};
function merge(manifest, records, sources, browserObservations = []) {
    const declarations = new Map(), files = structuredClone(manifest.files);
    for (const file of files) {
        assertSourcePath(file.path);
        assert.equal(hash(sources[file.path]), file.sourceHash, `XML source changed: ${file.path}`);
        file.sourceFingerprint = hash(sources[file.path].toString().replaceAll('\r\n', '\n'));
        file.lines = {};
        for (const item of file.declarations) {
            assert.ok(!declarations.has(item.id), 'Duplicate XML declaration');
            declarations.set(item.id, {item, source: file.path});
            item.hits = 0; item.evidence = [];
            if (item.effects) startFamilyDeclaration(item);
        }
    }
    const browser = correlateBrowserEvidence(manifest.run, records, new Map([...declarations].map(([id, {item}]) => [id, item])), browserObservations);
    assert.ok(records.length && records.some(record => record.readHook), 'No functioning XML config-read hook observed');
    const observerMeasurement = Object.keys(manifest.observers || {}).length > 0;
    const observerHook = records.some(record => record.observerHook === true);
    assert.ok(!observerMeasurement || observerHook, 'No functioning XML observer execution hook observed');
    const pluginMeasurement = Object.keys(manifest.plugins || {}).length > 0;
    const pluginHook = records.some(record => record.pluginHook === true);
    assert.ok(!pluginMeasurement || pluginHook, 'No functioning XML plugin execution hook observed');
    const preferenceMeasurement = Object.keys(manifest.preferences || {}).length > 0;
    const preferenceHook = records.some(record => record.preferenceHook === true);
    assert.ok(!preferenceMeasurement || preferenceHook, 'No functioning XML preference resolution hook observed');
    const diTotals = {};
    for (const [family, details] of Object.entries(diFamilies)) {
        const enabled = Object.values(manifest.preferences || {}).some(area => Object.keys(area.diUsage?.eligible?.[family] || {}).length);
        const hook = records.some(record => record.diUsageHooks?.[family] === true);
        assert.ok(!enabled || hook, `No functioning XML ${details.title.toLowerCase()} hook observed`);
        diTotals[family] = {total: 0, covered: 0, hook};
    }
    const layoutHook = records.some(record => record.layoutHook === true);
    const limitedHandles = new Map();
    const layoutTotals = {total: 0, covered: 0, hook: layoutHook, limitations: []};
    const layoutMeasurement = [...declarations.values()].some(({item}) => item.family === 'layout' && item.supported);
    assert.ok(!layoutMeasurement || layoutHook || records.every(record => record.layoutRequired === false),
        'No functioning XML layout hook observed');
    const requestLimitations = new Set();
    const configs = new Map();
    for (const {item} of declarations.values()) if (item.family === 'config' && item.supported) {
        if (!configs.has(item.path)) configs.set(item.path, []);
        configs.get(item.path).push(item);
    }
    // Config declarations whose XML origin is unmeasured for some read, with the reasons.
    // A read limits only the declarations that can supply its value.
    const limitedConfigs = new Map();
    const limit = (id, reason) => {
        if (!limitedConfigs.has(id)) limitedConfigs.set(id, new Set());
        limitedConfigs.get(id).add(reason);
    };
    const limitationReasons = item => (item.family === 'config' && limitedConfigs.get(item.id)) || new Set();
    const requests = [];
    const commands = new Map();
    const warnings = [];
    for (const record of records) {
        assert.equal(record.run, manifest.run, 'Stale XML request');
        assert.equal(record.manifest, manifest.id, 'XML manifest mismatch');
        const url = new URL(record.uri || '/', 'https://application.invalid');
        let scenario = url.searchParams.get('case');
        if (!BLOG_CONFIGURATION_ROUTE.test(url.pathname) || !cases.has((scenario || '').replace(WARM_REQUEST_SUFFIX, ''))) scenario = null;
        const events = [];
        const argumentApplications = new Set(record.events.filter(event => event.type === 'layout-argument-applied')
            .map(event => JSON.stringify([event.id, event.area, event.theme])));
        const layoutEffectHits = new Map();
        const layoutEffectKey = (id, type, area, theme) => JSON.stringify([id, type, area, theme]);
        for (const event of record.events) if (event.type?.startsWith('layout-')) {
            const key = layoutEffectKey(event.id, event.type, event.area, event.theme);
            layoutEffectHits.set(key, (layoutEffectHits.get(key) || 0) + event.hits);
        }
        for (const limitation of record.layoutLimitations || []) {
            assert.ok(Object.hasOwn(layoutLimitations, limitation), 'Unknown layout measurement limitation');
            requestLimitations.add(limitation);
        }
        for (const {reason, area, handles} of record.layoutScopedLimitations || []) {
            assert.ok(['layout-package-cache', 'layout-merge-cache', 'scheduled-layout-cache', 'missing-layout-origins'].includes(reason)
                && record.layoutLimitations?.includes(reason), 'Unexpected scoped layout limitation');
            assert.ok(['frontend', 'adminhtml'].includes(area));
            assert.ok(Array.isArray(handles) && handles.length && new Set(handles).size === handles.length, 'Invalid limited layout handles');
            for (const handle of handles) {
                assert.ok(typeof handle === 'string' && handle, 'Invalid layout handle');
                const key = JSON.stringify([area, handle]);
                if (!limitedHandles.has(key)) limitedHandles.set(key, new Set());
                limitedHandles.get(key).add(reason);
            }
        }
        for (const {path: read, scope, storedOverrides = [], maskedLeaves = [], ambiguousLeaves = [], ...other} of record.addedScopes || []) {
            assert.ok(typeof read === 'string' && !Object.keys(other).length, 'Invalid added-scope read');
            const withinRead = leaf => typeof leaf === 'string' && leaf && (read === '' || leaf === read || leaf.startsWith(read + '/'));
            assert.ok(Array.isArray(storedOverrides) && storedOverrides.every(withinRead), 'Invalid added-scope stored override');
            assert.ok(Array.isArray(maskedLeaves) && maskedLeaves.every(withinRead), 'Invalid added-scope masked leaf');
            assert.ok(Array.isArray(ambiguousLeaves) && ambiguousLeaves.every(withinRead), 'Invalid added-scope ambiguous leaf');
            const {type, code, id, website, ...rest} = scope || {};
            assert.ok(['websites', 'stores'].includes(type) && !Object.keys(rest).length
                && (code === undefined) !== (id === undefined) && (code === undefined || typeof code === 'string' && code !== '')
                && (id === undefined || /^\d+$/.test(id))
                && (website === undefined || type === 'stores' && typeof website === 'string' && website !== ''), 'Invalid added scope');
            const excluded = new Set([...storedOverrides, ...maskedLeaves]);
            for (const id of addedScopeOrigins(manifest, configs, read, scope, excluded, new Set(ambiguousLeaves))) limit(id, ADDED_SCOPE_REASON);
        }
        for (const [entries, reason, label] of [[record.changedValues, CHANGED_VALUE_REASON, 'changed-value'], [record.cacheReads, CACHE_READ_REASON, 'cache']]) {
            for (const {path: read, scope, ...rest} of entries || []) {
                assert.ok(typeof read === 'string' && read && !Object.keys(rest).length && ['default', 'websites', 'stores'].includes(scope?.type)
                    && Object.keys(scope).length === 2 && typeof scope.code === 'string' && (scope.type === 'default') === (scope.code === ''),
                    'Invalid ' + label + ' read');
                for (const id of valueOrigins(manifest, configs, leavesUnder(configs, read), scope)) limit(id, reason);
            }
        }
        for (const [id, areas] of Object.entries(record.ambiguousPlugins || {})) {
            assert.equal(record.pluginHook, true);
            for (const [area, callbacks] of Object.entries(areas)) for (const [key, seen] of Object.entries(callbacks)) {
                assert.equal(seen, true);
                pluginCallback(declarations.get(id)?.item, area, key).callback.ambiguousEntry = true;
            }
        }
        const observations = [...record.events.map(event => ({event})), ...(browser.get(record) || [])];
        for (const {event, evidence: browserEvidence} of observations) {
            assert.ok(Boolean(browserEvidence) === browserEffects.has(event.type), 'Unexpected browser XML observation origin');
            const declaration = declarations.get(event.id);
            const {item, source} = declaration ?? {};
            assert.ok(item?.supported || (item?.family === 'layout' && item.layout.kind === 'file-selection'), 'Unknown or unmeasured XML evidence');
            assert.ok(Number.isSafeInteger(event.hits) && event.hits > 0);
            const evidence = {run: record.run, request: record.request, type: event.type, ...browserEvidence};
            let covers = true;
            if (item.effects) {
                covers = observeFamilyEffect(item, event, evidence);
            } else if (item.family === 'events') {
                assert.ok(record.observerHook === true, 'Observer evidence without a functioning request hook');
                assert.equal(event.type, 'observer-execute');
                assert.deepEqual(event.registration, item.registration);
                assert.equal(item.areas[event.area]?.status, 'eligible', 'Observer evidence for an ineligible area');
                const target = manifest.observers?.[event.area]?.[event.registration.event]?.targets?.[event.registration.observer];
                assert.equal(target?.id, item.id, 'Observer evidence does not match effective provenance');
                item.areas[event.area].hits = (item.areas[event.area].hits || 0) + event.hits;
                Object.assign(evidence, {area: event.area, registration: item.registration});
            } else if (item.family === 'preferences') {
                assert.equal(record.preferenceHook, true, 'Preference evidence without a functioning request hook');
                assert.equal(event.type, 'preference-resolved');
                assert.deepEqual(Object.keys(event).sort(), ['area', 'hits', 'id', 'requested', 'type']);
                const outcome = item.areas[event.area];
                assert.equal(outcome?.status, 'eligible', 'Preference evidence for an ineligible area');
                const area = manifest.preferences?.[event.area];
                const route = area && Object.hasOwn(area.routes, event.requested) ? area.routes[event.requested] : null;
                assert.ok(route?.ids.includes(item.id) && route.resolved === outcome.resolved && outcome.origin?.id === item.id,
                    'Preference evidence does not match effective provenance');
                outcome.hits = (outcome.hits || 0) + event.hits;
                Object.assign(evidence, {area: event.area, requested: event.requested, binding: item.binding, resolved: outcome.resolved});
            } else if (Object.hasOwn(diFamilies, item.family)) {
                assert.equal(record.diUsageHooks?.[item.family], true, 'DI evidence without a functioning request hook');
                assert.equal(event.type, diFamilies[item.family].event);
                assert.deepEqual(Object.keys(event).sort(), ['area', 'hits', 'id', 'requested', 'type']);
                assert.ok(typeof event.requested === 'string' && event.requested);
                const outcome = item.areas[event.area];
                const usage = manifest.preferences?.[event.area]?.diUsage;
                assert.equal(outcome?.status, 'eligible', 'DI evidence for an ineligible area');
                assert.equal(outcome.origin?.id, item.id, 'DI evidence does not match the source declaration');
                assert.equal(usage?.eligible?.[item.family]?.[item.id], true, 'DI evidence does not match effective provenance');
                if (item.family === 'virtual-types') {
                    const route = Object.hasOwn(usage.virtualRoutes || {}, event.requested) ? usage.virtualRoutes[event.requested] : null;
                    assert.ok(route?.ids.includes(item.id) && route.resolved === outcome.resolved, 'Virtual type evidence does not match the factory route');
                }
                outcome.hits = (outcome.hits || 0) + event.hits;
                Object.assign(evidence, {area: event.area, requested: event.requested, binding: item.binding, resolved: outcome.resolved});
            } else if (item.family === 'layout') {
                assert.ok(record.layoutHook === true || item.layout.kind === 'file-selection', 'Layout evidence without a functioning request hook');
                assert.deepEqual(Object.keys(event).sort(), ['area', 'hits', 'id', 'theme', 'type']);
                assert.ok(layoutEvents[item.layout.kind]?.includes(event.type), 'Unexpected layout effect');
                assert.ok(['frontend', 'adminhtml'].includes(event.area), 'Unexpected layout evidence area');
                assert.ok(typeof event.theme === 'string' && event.theme.startsWith(event.area + '/'), 'Unexpected layout theme');
                assert.equal(manifest.layoutSources?.[source]?.targets[item.layout.ordinal]?.ids[item.layout.kind],
                    item.id, 'Layout evidence does not match manifest provenance');
                if (event.type === 'layout-argument-read') {
                    assert.ok(argumentApplications.has(JSON.stringify([event.id, event.area, event.theme])),
                        'Argument read without native application evidence');
                }
                const target = manifest.layoutSources?.[source]?.targets[item.layout.ordinal];
                for (const [valueKind, nameKind, valueType, nameType] of [
                    ['argument', 'argument-name', 'layout-argument-applied', 'layout-argument-name-applied'],
                    ['action-argument', 'action-argument-name', 'layout-action-argument-applied', 'layout-action-argument-name-applied'],
                ]) {
                    const valueHits = layoutEffectHits.get(layoutEffectKey(target?.ids[valueKind], valueType, event.area, event.theme));
                    const nameHits = layoutEffectHits.get(layoutEffectKey(target?.ids[nameKind], nameType, event.area, event.theme));
                    if (item.layout.kind === nameKind && event.type === nameType) {
                        assert.ok(valueHits > 0 && valueHits === nameHits, 'Argument name application without matching native value evidence');
                    }
                    if (item.layout.kind === valueKind && event.type === valueType && target?.ids[nameKind]) {
                        assert.ok(nameHits > 0 && valueHits === nameHits, 'Native value application without matching argument name evidence');
                    }
                }
                Object.assign(evidence, {area: event.area, theme: event.theme});
            } else if (item.family === 'plugins') {
                assert.equal(record.pluginHook, true, 'Plugin evidence without a functioning request hook');
                assert.equal(event.type, 'plugin-execute');
                assert.deepEqual(Object.keys(event).sort(), ['area', 'callback', 'hits', 'id', 'name', 'type']);
                assert.equal(event.name, item.registration.name);
                const {subject, method, phase} = event.callback;
                const identity = {subject, method, phase};
                assert.deepEqual(event.callback, identity);
                const {outcome, callback} = pluginCallback(item, event.area, callbackKey(identity));
                const target = manifest.plugins?.[event.area]?.[subject]?.targets?.[event.name]?.[method]?.[phase];
                assert.equal(target?.id, item.id, 'Plugin evidence does not match effective provenance');
                outcome.hits = (outcome.hits || 0) + event.hits;
                callback.hits = (callback.hits || 0) + event.hits;
                Object.assign(evidence, {area: event.area, registration: item.registration, callback: identity});
            } else {
                assert.equal(event.type, item.family === 'config' ? 'config-read' : 'system-field-render');
                assert.ok(['default', 'websites', 'stores'].includes(event.requestedScope.type));
                assert.equal(typeof event.requestedScope.code, 'string');
                evidence.requestedScope = event.requestedScope;
            }
            if (covers && (item.family !== 'layout' || countsAsLayoutCoverage(event.type))) item.hits += event.hits;
            const key = item.family === 'layout'
                ? JSON.stringify([evidence.type, evidence.area, evidence.theme])
                : JSON.stringify(evidence);
            const evidenceKeys = declaration.evidenceKeys ??= new Set();
            if (!evidenceKeys.has(key)) {
                evidenceKeys.add(key);
                item.evidence.push(evidence);
            }
            events.push(event);
        }
        const limitations = [...new Set(record.layoutLimitations || [])].sort().map(key => layoutLimitations[key]);
        if (events.length || scenario || limitations.length) {
            const command = record.tool && commands.get(record.request);
            if (command) {
                assert.equal(command.tool, record.tool);
                command.events.push(...events);
                if (limitations.length) {
                    command.layoutLimitations = [...new Set([...(command.layoutLimitations || []), ...limitations])].sort();
                }
            } else {
                const request = {id: record.request, case: scenario, ...(record.tool ? {tool: record.tool} : {}), events,
                    ...(limitations.length ? {layoutLimitations: limitations} : {})};
                requests.push(request);
                if (record.tool) commands.set(record.request, request);
            }
        }
    }
    const pluginTotals = {total: 0, covered: 0};
    const observerTotals = {total: 0, covered: 0};
    const preferenceTotals = {total: 0, covered: 0};
    for (const file of files) {
        if (file.reason) warnings.push({path: file.path, reason: file.reason});
        for (const item of file.declarations) {
            item.state = item.supported ? (item.hits ? 'covered' : 'uncovered') : 'unmeasured';
            if (item.effects) warnings.push(...familyWarnings(item, file.path));
            if (item.family === 'layout') {
                const decisions = new Set(item.evidence.map(event => layoutDecisions[event.type]).filter(Boolean));
                if (item.state === 'uncovered' && ['page', 'generic'].includes(item.layout.fileType)) {
                    // Theme fallback and replacement cannot be inferred from a cache key.
                    if (file.layoutProvider ? file.layoutProvider.type === 'module' : /^(?:app\/code\/|vendor\/[^/]+\/[^/]+\/.*view\/)/.test(file.path)) {
                        const areas = item.declaredScope.type === 'base' ? ['frontend', 'adminhtml'] : [item.declaredScope.type];
                        for (const area of areas) {
                            for (const key of limitedHandles.get(JSON.stringify([area, item.layout.handle])) || []) {
                                decisions.add(layoutLimitations[key]);
                            }
                        }
                    }
                }
                if (item.supported && decisions.size) {
                    item.reason = [...decisions].sort().map(reason => reason.replace(/\.$/, '')).join('. ');
                    if (!item.hits) item.state = 'unmeasured';
                }
                if (item.state !== 'unmeasured') layoutTotals.total++;
                if (item.state === 'covered') layoutTotals.covered++;
                if (item.state === 'unmeasured' || decisions.size) warnings.push({path: file.path, declaration: item.id, reason: item.reason});
            } else if (item.areas) {
                const totals = {plugins: pluginTotals, events: observerTotals, preferences: preferenceTotals, ...diTotals}[item.family];
                for (const [area, outcome] of Object.entries(item.areas)) {
                    outcome.hits ??= 0;
                    outcome.state = outcome.status === 'eligible' ? (outcome.hits ? 'covered' : 'uncovered') : 'unmeasured';
                    if (outcome.status === 'eligible') {
                        totals.total++;
                        if (outcome.hits) totals.covered++;
                    }
                    for (const callback of Object.values(outcome.callbacks || {})) {
                        callback.hits ??= 0;
                        callback.state = callback.hits ? 'covered' : 'uncovered';
                        if (callback.ambiguousEntry) warnings.push({path: file.path, declaration: item.id, area,
                            reason: `Unconfirmed entry to ${callback.subject}::${callback.method} (${callback.phase}) after a TypeError at the callback declaration`});
                    }
                    for (const callback of Object.values(outcome.unmeasuredCallbacks || {})) {
                        callback.state = 'unmeasured';
                        warnings.push({path: file.path, declaration: item.id, area,
                            reason: `${callback.subject}::${callback.method} (${callback.phase}) — ${callback.reason}`});
                    }
                    if (['ambiguous', 'unsupported'].includes(outcome.status)) {
                        warnings.push({path: file.path, declaration: item.id, area, reason: outcome.reason});
                    }
                }
            } else if (item.supported && limitationReasons(item).size) {
                // The run-start manifest cannot attribute these reads; covered declarations keep their own evidence.
                item.reason = [...limitationReasons(item)].sort().map(reason => reason.replace(/\.$/, '')).join('. ');
                if (!item.hits) item.state = 'unmeasured';
                warnings.push({path: file.path, declaration: item.id, reason: item.reason});
            } else if (!item.supported) warnings.push({path: file.path, declaration: item.id, reason: item.reason});
            for (let line = item.startLine; line <= (item.highlightEndLine ?? item.endLine); line++) {
                const previous = file.lines[line];
                const hits = (previous?.hits || 0) + item.hits;
                const supported = item.state !== 'unmeasured' || previous?.state === 'uncovered' || previous?.state === 'covered';
                file.lines[line] = {hits, state: supported ? (hits ? 'covered' : 'uncovered') : 'unmeasured'};
            }
        }
        const lines = Object.values(file.lines).filter(line => line.state !== 'unmeasured');
        file.total = lines.length; file.covered = lines.filter(line => line.hits > 0).length;
    }
    layoutTotals.limitations = [...requestLimitations].sort().map(key => layoutLimitations[key]);
    const total = files.reduce((sum, file) => sum + file.total, 0);
    const covered = files.reduce((sum, file) => sum + file.covered, 0);
    return {schemaVersion: 1, run: manifest.run, manifest: manifest.id, complete: true, sourcesUnchanged: true,
        collectorErrors: [], observers: {...observerTotals, hook: observerHook}, plugins: {...pluginTotals, hook: pluginHook},
        preferences: {...preferenceTotals, hook: preferenceHook}, layout: layoutTotals,
        ...Object.fromEntries(Object.entries(diFamilies).map(([family, details]) => [details.key, diTotals[family]])),
        total, covered, percent: total ? covered / total * 100 : null, warnings, files, requests};
}
function writeReport(result, sources, directory = 'coverage/xml') {
    writeXmlPages(result, sources, directory, diFamilies);
    writeXmlJson(path.join(directory, 'coverage.json'), result);
}

function report() {
    const read = file => JSON.parse(fs.readFileSync(file));
    assert.equal(fs.existsSync('coverage/.active-run'), false, 'Stop and drain collection before XML reporting');
    const run = read('coverage/run.json'), manifest = read('coverage/xml-manifest.json');
    assert.equal(run.id, manifest.run);
    const raw = `coverage/raw/php/${run.id}`;
    assert.ok(!fs.readdirSync(raw).some(file => file.endsWith('.error')), 'Failed PHP collection');
    assert.ok(!fs.readdirSync(raw).some(file => file.endsWith('.xml-error')),
        'Failed XML collection. The PHP report printed the reasons; inspect coverage/raw/php and PHP-FPM logs.');
    const metadata = fs.readdirSync(raw).filter(file => XML_REQUEST_METADATA.test(file));
    const records = metadata.map(file => {
        const request = read(`${raw}/${file}`);
        assert.ok(request.xml, 'Missing XML runtime evidence');
        if (request.commandId) {
            assert.equal(request.commandId, file.split('.')[0], 'Mismatched CLI XML record');
            assert.ok(['magento', 'magerun'].includes(request.tool), 'Invalid CLI XML tool');
        }
        return {...request.xml, uri: request.uri, method: request.method, status: request.status, tool: request.commandId ? request.tool : undefined, request: request.commandId ?? file.slice(0, -5)};
    });
    const sources = readSources(manifest.files);
    const result = merge(manifest, records, sources, readXmlBrowserEvidence(run.id));
    writeReport(result, sources);
    return result;
}
module.exports = {merge, writeReport, report, layoutEvents, countsAsLayoutCoverage};
if (require.main === module) report();
