#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }

manifest_sha256() {
    local checksum
    checksum=$(sha256sum "$1") || return
    printf '%s\n' "${checksum%% *}"
}

samples_repo=MageLens/SampleTests
magelens_repo=MageLens/MageLens
mode=${1:-}
run=${2:-}
usage='Usage: publish-release.sh resolve RUN_ID | publish-release.sh publish RUN_ID TAG'
[[ "$run" =~ ^[1-9][0-9]*$ ]] || fail "$usage"
case "$mode" in
    resolve) [[ $# == 2 ]] || fail "$usage" ;;
    publish)
        [[ $# == 3 && -n "$3" ]] || fail "$usage"
        [[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]] ||
            fail 'Run the MageLens Publish SampleTests demo release workflow.'
        [[ -n "${SAMPLETESTS_RELEASE_TOKEN:-}" ]] || fail 'Configure the SAMPLETESTS_RELEASE_TOKEN Actions secret.'
        ;;
    *) fail "$usage" ;;
esac
samples_gh() {
    GH_TOKEN="$SAMPLETESTS_RELEASE_TOKEN" gh "$@"
}

work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT

run_endpoint="repos/$magelens_repo/actions/runs/$run"
gh api "$run_endpoint" > "$work/run.json"
jq -e --arg repository "$magelens_repo" '
    .repository.full_name == $repository and .head_repository.full_name == $repository and
    .path == ".github/workflows/demo-reports.yml" and .event == "push" and
    (.head_branch | startswith("demo-qualification/"))
' "$work/run.json" >/dev/null || fail "MageLens run $run is not a demo qualification push."
revision=$(jq -er '.head_sha | select(test("^[a-f0-9]{40}$"))' "$work/run.json")
gh api "repos/$magelens_repo/contents/compose/docker/demo.lock.json?ref=$revision" --jq .content |
    base64 --decode > "$work/demo.lock.json"
tag=$(jq -er '.samples.tag | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))' "$work/demo.lock.json")
samples=$(jq -er --arg repository "$samples_repo" '
    select(.schema == 1 and .samples.repository == $repository) |
    .samples.commit | select(test("^[a-f0-9]{40}$"))
' "$work/demo.lock.json")

if [[ "$mode" == resolve ]]; then
    printf '%s\n' "$tag"
    exit 0
fi
[[ "$tag" == "$3" ]] || fail "Qualification run $run pins $tag, but the publishing job is queued for $3."
magelens_branch=$(gh api "repos/$magelens_repo" --jq .default_branch)
[[ "${GITHUB_WORKFLOW_REF:-}" == "$magelens_repo/.github/workflows/publish-sample-tests.yml@refs/heads/$magelens_branch" ]] ||
    fail 'Run the MageLens Publish SampleTests demo release workflow from the default branch.'

printf -v notes_prefix 'Qualified SampleTests commit `%s` with [MageLens at `%s`](https://github.com/%s/commit/%s). The attached manifest records the exact Blog and companion revisions and all four demo results. [Qualification run](https://github.com/%s/actions/runs/' \
    "$samples" "$revision" "$magelens_repo" "$revision" "$magelens_repo"
checksum_line=$'\n\n''Manifest SHA-256 `'
qualification_pattern='^([1-9][0-9]*)(/attempts/([1-9][0-9]*))?\)('"$checksum_line"'([a-f0-9]{64})`)?$'

draft_run=''
draft_attempt=''
draft_checksum=''
asset_state=''
if release=$(samples_gh release view "$tag" --repo "$samples_repo" --json isDraft,body,assets 2>/dev/null); then
    jq -e '.isDraft == true' <<< "$release" >/dev/null ||
        fail "SampleTests $tag is already published. Use a new version for a different demo combination."
    body=$(jq -r .body <<< "$release")
    [[ "$body" == "$notes_prefix"* && "${body#"$notes_prefix"}" =~ $qualification_pattern ]] ||
        fail "SampleTests $tag has a draft with different release notes. Use the same MageLens and SampleTests commits as the draft."
    draft_run=${BASH_REMATCH[1]}
    draft_attempt=${BASH_REMATCH[3]}
    draft_checksum=${BASH_REMATCH[5]}
    [[ -z "$draft_checksum" || -n "$draft_attempt" ]] || fail "Missing qualification attempt in draft $tag."
    asset_state=$(jq -r '.assets[] | select(.name == "demo-combination.json") | .state' <<< "$release")
    case "$asset_state" in
        ''|starter) ;;
        uploaded)
            [[ "$run" == "$draft_run" ]] || fail "Resume draft $tag with its original qualification run $draft_run."
            samples_gh release download "$tag" --repo "$samples_repo" --pattern demo-combination.json --output "$work/existing.json"
            # Older drafts recorded the attempt only in the manifest.
            if [[ -z "$draft_attempt" ]]; then
                draft_attempt=$(jq -er --arg run "$run" '
                    .qualification | select(.run == $run) | .attempt | select(type == "number")
                ' "$work/existing.json") || fail "Cannot read the qualification attempt from the manifest on draft $tag."
            fi
            ;;
        *) fail "Cannot resume draft $tag with demo-combination.json in state $asset_state." ;;
    esac
fi

validate_attempt() {
    local attempt=$1 run_json=$2
    [[ "$attempt" =~ ^[1-9][0-9]*$ ]] || fail "Invalid qualification attempt for MageLens run $run."
    jq -e --arg revision "$revision" --argjson attempt "$attempt" '
        .head_sha == $revision and .run_attempt == $attempt and
        .status == "completed" and .conclusion == "success"
    ' "$run_json" >/dev/null || fail "MageLens run $run attempt $attempt is not a successful demo qualification push."
}

cases=(luma-cypress luma-playwright hyva-cypress hyva-playwright)
download_reports() {
    local attempt=$1 case_name report directory="$work/reports-$1"
    gh run download "$run" --repo "$magelens_repo" --pattern "demo-report-*-attempt-$attempt" --dir "$directory" ||
        return 1
    reports=()
    for case_name in "${cases[@]}"; do
        report="$directory/demo-report-$case_name-attempt-$attempt/demo-result.json"
        [[ -s "$report" ]] || return 1
        reports+=("$report")
    done
}

if [[ "$asset_state" == uploaded && -n "$draft_checksum" ]]; then
    attempt=$draft_attempt
    checksum=$(manifest_sha256 "$work/existing.json")
    [[ "$checksum" == "$draft_checksum" ]] ||
        fail "The manifest already uploaded to draft $tag does not match its recorded SHA-256."
    jq -e --arg run "$run" --argjson attempt "$attempt" --arg revision "$revision" \
      --arg repository "$magelens_repo" --slurpfile pins "$work/demo.lock.json" '
        .magelens == {repository: $repository, commit: $revision} and .pins == $pins[0] and
        .qualification.run == $run and .qualification.attempt == $attempt
    ' "$work/existing.json" >/dev/null || fail "The manifest on draft $tag does not match the pins or qualification attempt."
else
    latest_attempt=$(jq -r '.run_attempt' "$work/run.json")
    attempt=$latest_attempt
    if [[ "$draft_run" == "$run" && -n "$draft_attempt" ]]; then
        attempt=$draft_attempt
        [[ "$attempt" =~ ^[1-9][0-9]*$ ]] || fail "Invalid qualification attempt for MageLens run $run."
        gh api "$run_endpoint/attempts/$attempt" > "$work/attempt.json"
        validate_attempt "$attempt" "$work/attempt.json"
    else
        validate_attempt "$attempt" "$work/run.json"
    fi

    if ! download_reports "$attempt"; then
        [[ "$asset_state" != uploaded ]] ||
            fail "Cannot verify the uploaded manifest on draft $tag without its original reports or a recorded SHA-256."
        [[ "$latest_attempt" =~ ^[1-9][0-9]*$ && "$latest_attempt" -gt "$attempt" ]] ||
            fail "Missing reports from attempt $attempt. Re-run all jobs or qualify the same MageLens commit in a fresh run."
        attempt=$latest_attempt
        validate_attempt "$attempt" "$work/run.json"
        download_reports "$attempt" ||
            fail "Missing reports from attempt $attempt. Re-run all jobs or qualify the same MageLens commit in a fresh run."
    fi

    for index in "${!cases[@]}"; do
        case_name=${cases[index]}
        report=${reports[index]}
        theme=${case_name%-*}
        runner=${case_name#*-}
        jq -e --arg revision "$revision" --arg repository "$magelens_repo" --arg theme "$theme" --arg runner "$runner" \
          --slurpfile pins "$work/demo.lock.json" '
            .commit == $revision and .theme == $theme and .runner == $runner and
            .revisions == {magelens: {repository: $repository, commit: $revision}, pins: $pins[0]} and
            ([.tests[].title] | sort) == $pins[0].journeys and all(.tests[]; .status == "passed")
        ' "$report" >/dev/null || fail "The $case_name demo report does not match the pins or has incomplete journeys."
    done

    jq -s --arg run "$run" --argjson attempt "$attempt" '
        .[0].revisions + {
            qualification: {
                run: $run,
                attempt: $attempt,
                cases: map({theme, runner, browser, passed: (.tests | length)})
            }
        }
    ' "${reports[@]}" > "$work/demo-combination.json"

    checksum=$(manifest_sha256 "$work/demo-combination.json")
    if [[ "$asset_state" == uploaded ]]; then
        cmp -s "$work/demo-combination.json" "$work/existing.json" ||
            fail "The manifest already uploaded to draft $tag differs from this qualification attempt."
    elif [[ "$run" == "$draft_run" && "$attempt" == "$draft_attempt" && -n "$draft_checksum" ]]; then
        [[ "$checksum" == "$draft_checksum" ]] ||
            fail "The manifest for draft $tag does not match its recorded SHA-256."
    fi
fi

# Retain a commit from the reviewed MageLens history and a sample commit from main.
magelens_ref=$(jq -rn --arg branch "$magelens_branch" '$branch | @uri')
magelens_behind=$(gh api "repos/$magelens_repo/compare/$revision...${magelens_ref}" --jq .behind_by)
if [[ "$magelens_behind" != 0 && "$magelens_branch" != main ]]; then
    magelens_behind=$(gh api "repos/$magelens_repo/compare/$revision...main" --jq .behind_by)
fi
[[ "$magelens_behind" == 0 ]] || fail "MageLens commit $revision must be part of main or $magelens_branch before publishing."
samples_behind=$(samples_gh api "repos/$samples_repo/compare/$samples...main" --jq .behind_by)
[[ "$samples_behind" == 0 ]] || fail "SampleTests commit $samples must be merged into main before publishing."

refs=$(git ls-remote --tags "https://github.com/$samples_repo.git" "refs/tags/$tag" "refs/tags/$tag^{}")
resolved=$(awk 'NR == 1 { commit = $1 } /\^\{\}$/ { commit = $1 } END { print commit }' <<< "$refs")
if [[ -z "$resolved" ]]; then
    samples_gh api --method POST "repos/$samples_repo/git/refs" -f ref="refs/tags/$tag" -f sha="$samples" >/dev/null
else
    [[ "$resolved" == "$samples" ]] || fail "Existing SampleTests tag $tag resolves to $resolved, expected $samples."
fi

notes="$notes_prefix$run/attempts/$attempt)$checksum_line$checksum"'`'
printf '%s\n' "$notes" > "$work/notes.md"
if [[ -z "$draft_run" ]]; then
    samples_gh release create "$tag" --repo "$samples_repo" --verify-tag --draft \
        --title "SampleTests $tag" --notes-file "$work/notes.md"
else
    printf 'Resuming draft SampleTests %s.\n' "$tag"
    if [[ "$asset_state" != uploaded && "$body" != "$notes" ]]; then
        samples_gh release edit "$tag" --repo "$samples_repo" --notes-file "$work/notes.md"
    fi
fi

case "$asset_state" in
    '') samples_gh release upload "$tag" "$work/demo-combination.json" --repo "$samples_repo" ;;
    starter) samples_gh release upload "$tag" "$work/demo-combination.json" --repo "$samples_repo" --clobber ;;
    uploaded) ;;
esac
samples_gh release edit "$tag" --repo "$samples_repo" --draft=false --notes-file "$work/notes.md"
