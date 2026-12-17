#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -euo pipefail

# The workflow gives the checkout copy and Magento's bind mount to Warden's UID.
# Usage: tests/warden/e2e.sh [playwright|cypress]
root=$(cd "$(dirname "$0")/../.." && pwd)
runner=${1:-playwright}
case $runner in
    # The Playwright spec holds the interrupted run itself; Cypress gets a separate spec for that run.
    playwright) specs=Test/Playwright spec=$root/tests/warden/todo.spec.js failing=failing.spec.js options=() interrupt='' ;;
    cypress) specs=Test/Cypress spec=$root/tests/fixtures/todo/todo.cy.js failing=failing.cy.js options=(--cypress)
        interrupt=$root/tests/warden/interrupt.cy.js ;;
    *) echo 'Usage: tests/warden/e2e.sh [playwright|cypress]' >&2; exit 2 ;;
esac
project=$(mktemp -d "$WARDEN_HOME_DIR/shop-XXXXXXXX")
image_namespace="magelens-warden-e2e-${project##*/}"
php_tag="${image_namespace,,}:php"
nginx_tag="${image_namespace,,}:nginx"
launcher_pid=
mkdir -p "$project/web" "$project/.warden" "$WARDEN_COMPOSER_DIR"
cd "$project"
cat > .env <<EOF
WARDEN_ENV_NAME=magelens-warden-e2e
WARDEN_ENV_TYPE=magento2
WARDEN_WEB_ROOT=/web
TRAEFIK_DOMAIN=magelens-warden.test
TRAEFIK_SUBDOMAIN=app
PHP_VERSION=8.4
COMPOSER_VERSION=2
NODE_VERSION=22
WARDEN_DB=1
MYSQL_DISTRIBUTION=mariadb
MARIADB_VERSION=11.4
WARDEN_REDIS=0
WARDEN_ELASTICSEARCH=0
WARDEN_ELASTICHQ=0
WARDEN_OPENSEARCH=1
OPENSEARCH_VERSION=2.19
WARDEN_RABBITMQ=0
WARDEN_VARNISH=0
EOF
cat > .warden/warden-env.yml <<'YAML'
services:
  php-debug:
    profiles: [debug]
  php-fpm:
    volumes:
      - ./.warden/log.ini:/etc/php.d/97-warden-ci-log.ini:ro
  nginx:
    volumes:
      - ./.warden/redirect.conf:/etc/nginx/default.d/magelens-redirect.conf:ro
  db:
    entrypoint: ["/bin/bash", "/magelens-db/start.sh"]
    command: ["mariadbd"]
    volumes:
      - ./.warden:/magelens-db:ro
YAML
cat > .warden/redirect.conf <<'NGINX'
location = / {
    absolute_redirect off;
    return 302 /todo/;
}
NGINX
cat > .warden/start.sh <<'BASH'
set -euo pipefail
while [[ -f /magelens-db/delay-db ]]; do sleep 0.2; done
exec docker-entrypoint.sh "$@"
BASH
printf 'log_errors=On\nerror_log=/var/www/html/var/log/warden-e2e.log\n' > .warden/log.ini
printf 'WARDEN_DNSMASQ_ENABLE=0\nWARDEN_PHPMYADMIN_ENABLE=0\n' > "$WARDEN_HOME_DIR/.env"
cleanup() {
    local rc=$?
    trap - EXIT
    if [[ -n "$launcher_pid" ]]; then
        kill -KILL -- "-$launcher_pid" 2>/dev/null || true
        wait "$launcher_pid" 2>/dev/null || true
    fi
    cd "$project" || exit 1
    rm -f .warden/delay-db
    if (( rc )); then
        # The store is a public disposable fixture. Only print error summaries.
        for log in web/var/log/{exception,system,warden-e2e}.log; do
            if [[ -f "$log" ]]; then
                grep -E 'CRITICAL|ERROR|Fatal error|Uncaught' "$log" | cut -c1-500 | tail -10 || true
            fi
        done
        for report in web/var/report/*; do
            [[ ! -f "$report" ]] || php -r '$e=json_decode(file_get_contents($argv[1]),true); if (isset($e[0])) echo substr($e[0],0,500),PHP_EOL;' "$report"
        done
    fi
    warden env down --volumes || rc=1
    warden svc down --volumes || rc=1
    for tag in "$php_tag" "$nginx_tag"; do
        if docker image inspect "$tag" >/dev/null 2>&1; then docker image rm "$tag" || rc=1; fi
    done
    exit "$rc"
}
trap cleanup EXIT
warden svc up -d
# Give the fixture private image tags so retagging exercises restoration without
# moving Warden's shared tags on the local Docker host.
configured_images=$(warden env config --format json | node -e '
    const config = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    console.log(config.services["php-fpm"].image);
    console.log(config.services.nginx.image);')
mapfile -t image_names <<< "$configured_images"
for image in "${image_names[@]}"; do
    docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
done
php_image=$(docker image inspect --format '{{.Id}}' "${image_names[0]}")
nginx_image=$(docker image inspect --format '{{.Id}}' "${image_names[1]}")
docker tag "$php_image" "$php_tag"
docker tag "$nginx_image" "$nginx_tag"
cat > .warden/warden-env.linux.yml <<YAML
services:
  php-fpm:
    image: $php_tag
  nginx:
    image: $nginx_tag
YAML
warden env up -d
run_php() { warden env exec -T php-fpm "$@"; }
url=https://app.magelens-warden.test/
end=$((SECONDS+150))
until run_php curl -fsS http://opensearch:9200/_cluster/health >/dev/null && warden env exec -T db mariadb-admin ping --silent -umagento -pmagento; do
    (( SECONDS < end )) || exit 1
    sleep 3
done
version=$(awk -F'"' '/^MAGEOS_VERSION:/ {print $2}' "$root/compose/dependencies.yaml")
run_php composer2 create-project --no-install --no-interaction --no-progress --prefer-dist --repository=https://repo.mage-os.org/ "mage-os/project-community-edition:$version" .
run_php bash -s -- composer2 < "$root/compose/docker/php/configure-composer-advisories.sh"
run_php composer2 install --no-interaction --no-progress --prefer-dist
module=web/app/code/Vitalii/TodoList
mkdir -p "$module/$specs" "$module/Test/MageLens"
cp -R "$root/tests/fixtures/todo/module/." "$module/"
cp "$spec" "$module/$specs/"
cp "$root/tests/warden/hooks.php" "$module/Test/MageLens/"
run_php php bin/magento setup:install --base-url="$url" --base-url-secure="$url" --use-secure=1 --use-secure-admin=1 \
    --db-host=db --db-name=magento --db-user=magento --db-password=magento --backend-frontname=admin \
    --language=en_US --currency=USD --timezone=UTC --use-rewrites=1 --search-engine=opensearch --opensearch-host=opensearch --no-interaction
run_php php bin/magento deploy:mode:set developer
run_php php bin/magento cache:disable full_page block_html
for key in dev/js/merge_files dev/js/minify_files dev/js/enable_js_bundling dev/template/minify_html dev/css/minify_files dev/css/merge_css_files dev/static/sign; do
    run_php php bin/magento config:set "$key" 0
done
run_php php bin/magento config:set design/theme/theme_id "$(run_php php -r '
    require "app/bootstrap.php";
    $om=Magento\Framework\App\Bootstrap::create(BP,$_SERVER)->getObjectManager();
    $theme=$om->get(Magento\Theme\Model\ResourceModel\Theme\CollectionFactory::class)->create()->getThemeByFullPath("frontend/Magento/luma");
    if (!$theme->getId()) exit(1);
    echo $theme->getId();')"
run_php php bin/magento indexer:reindex
run_php php bin/magento cache:clean
check_store() {
    [[ $(run_php curl -kfSs -o /dev/null -w '%{http_code}' "$url") == 302 ]] || return 1
    run_php curl -kfSs "${url}todo/" > "$project/page.html" && grep -Fq 'Tasks for today' "$project/page.html"
}
snapshot() {
    for s in php-fpm nginx; do docker inspect --format '{{.Image}}' "$(warden env ps -q "$s")"; done
    warden env ps -q db
    sha256sum .env web/app/etc/{env,config}.php
    find "$module" -type f -print0 | sort -z | xargs -0 sha256sum
}
check_store
snapshot > "$project/before"
coverage="$root/compose/coverage"
runtime="$root/compose/.runtime"
warden_coverage=("$root/compose/bin/warden-coverage" "$project" ${options[@]+"${options[@]}"})
warden_restore=("$root/compose/bin/warden-coverage" "$project" --restore)
original_containers=$(warden env ps -q php-fpm nginx db)
cp .env "$project/no-varnish.env"
sed '/^WARDEN_VARNISH=/d' "$project/no-varnish.env" > .env
if "${warden_coverage[@]}" > "$project/varnish.log" 2>&1; then
    echo 'Expected preflight to reject Warden’s default Varnish service.' >&2
    exit 1
fi
mv "$project/no-varnish.env" .env
grep -Fq 'Warden coverage requires Varnish to be disabled.' "$project/varnish.log"
[[ $(warden env ps -q php-fpm nginx db) == "$original_containers" && ! -e "$runtime/warden-session" ]]
echo 'Warden rejected the default Varnish configuration before changing services.'

mkdir -p "$runtime/warden-session" .magelens-coverage.lock
"${warden_restore[@]}"
[[ ! -e "$runtime/warden-session" && ! -e .magelens-coverage.lock ]]
[[ $(warden env ps -q php-fpm nginx db) == "$original_containers" ]]

touch web/var/magelens-warden-interrupt
[[ -z $interrupt ]] || cp "$interrupt" "$module/$specs/"
# The first Cypress launch may need to build the runner from source before warm-up.
startup_minutes=10
if [[ $runner == cypress ]]; then startup_minutes=35; fi
setsid "${warden_coverage[@]}" > "$project/interrupted.log" 2>&1 &
launcher_pid=$!
end=$((SECONDS + startup_minutes * 60))
until [[ -f "$coverage/warden-interrupt-ready" ]]; do
    if ! kill -0 "$launcher_pid" 2>/dev/null || (( SECONDS >= end )); then
        cat "$project/interrupted.log" >&2
        exit 1
    fi
    sleep 1
done
[[ -f "$coverage/.active-run" && -f "$runtime/hooks-active" && -f web/var/magelens-warden-fixture ]]
run_php php "${module#web/}/Test/MageLens/hooks.php" check-active
if "${warden_restore[@]}" > "$project/active.log" 2>&1; then
    echo 'Restore unexpectedly accepted a running suite.' >&2
    exit 1
fi
grep -Fq 'Coverage is still running.' "$project/active.log"
kill -KILL -- "-$launcher_pid"
wait "$launcher_pid" 2>/dev/null && exit 1
launcher_pid=
# Simulate the containers left stopped by a host reboot, without touching other projects.
services=$(warden env ps -q php-fpm nginx db opensearch)
mapfile -t stopped_services <<< "$services"
[[ ${#stopped_services[@]} == 4 ]]
runner_id=$(docker ps -q --filter label=com.docker.compose.project=magelens-warden-e2e --filter label=com.docker.compose.service=runner)
docker stop "$runner_id" "${stopped_services[@]}"
docker tag "$nginx_image" "$php_tag"
docker tag "$php_image" "$nginx_tag"
touch .warden/delay-db
setsid "${warden_restore[@]}" > "$project/restore.log" 2>&1 &
launcher_pid=$!
end=$((SECONDS+120))
until grep -Fq 'Waiting for the Magento database before fixture cleanup' "$project/restore.log"; do
    if ! kill -0 "$launcher_pid" 2>/dev/null || (( SECONDS >= end )); then
        cat "$project/restore.log" >&2
        exit 1
    fi
    sleep 1
done
[[ -f web/var/magelens-warden-fixture && -f "$runtime/hooks-active" ]]
rm .warden/delay-db
wait "$launcher_pid" || { cat "$project/restore.log" >&2; exit 1; }
launcher_pid=
cat "$project/restore.log"
[[ $(docker image inspect --format '{{.Id}}' "$php_tag") == "$nginx_image" ]]
[[ $(docker image inspect --format '{{.Id}}' "$nginx_tag") == "$php_image" ]]
[[ -z $interrupt ]] || rm "$module/$specs/${interrupt##*/}"
snapshot > "$project/recovered"
diff -u "$project/before" "$project/recovered"
check_store
run_php php "${module#web/}/Test/MageLens/hooks.php" check-clean
for marker in "$runtime/workflow.lock" "$runtime/runner-suite" "$runtime/hooks-active" "$runtime/warden-session" \
    "$coverage/.active-run" "$coverage/index.html" web/var/magelens-warden-fixture .magelens-coverage.lock; do
    [[ ! -e "$marker" && ! -L "$marker" ]] || { printf 'Interrupted run left %s behind.\n' "$marker" >&2; exit 1; }
done
echo 'Warden waited for MariaDB, cleaned the interrupted fixtures, and restored the original images after both tags moved.'
rm web/var/magelens-warden-interrupt
# A failing suite still publishes its report, exits non-zero and leaves the store unchanged.
sed 's/Tasks for today/Text that the page never shows/' "$spec" > "$module/$specs/$failing"
if "${warden_coverage[@]}" > "$project/failing.log" 2>&1; then
    cat "$project/failing.log" >&2
    echo 'A failing suite was reported as passing.' >&2
    exit 1
fi
rm "$module/$specs/$failing"
node -e 'const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (r.totalFailed !== 1 || r.totalPassed !== 1) process.exit(1);' "$coverage/$runner-results.json"
[[ -s "$coverage/index.html" ]]
if [[ $runner == cypress ]]; then
    [[ -n $(find "$root/compose/cypress/screenshots" -name '*.png' -print -quit) ]]
fi
snapshot > "$project/after-failure"
diff -u "$project/before" "$project/after-failure"
check_store
run_php php "${module#web/}/Test/MageLens/hooks.php" check-clean
echo 'Warden published the report of a failing suite and left the store unchanged.'
setsid "${warden_coverage[@]}" > "$project/complete.log" 2>&1 &
launcher_pid=$!
end=$((SECONDS+600))
until [[ -s "$runtime/warden-session/coverage.pid" ]]; do
    if ! kill -0 "$launcher_pid" 2>/dev/null || (( SECONDS >= end )); then
        cat "$project/complete.log" >&2
        exit 1
    fi
    sleep 1
done
# The launcher has released both reservation locks and must wait for this one during teardown.
exec 8< "$project"
flock -n 8
until pgrep -P "$launcher_pid" -x flock >/dev/null; do
    if ! kill -0 "$launcher_pid" 2>/dev/null || (( SECONDS >= end )); then
        cat "$project/complete.log" >&2
        exit 1
    fi
    sleep 1
done
exec 8<&-
wait "$launcher_pid" || { cat "$project/complete.log" >&2; exit 1; }
launcher_pid=
cat "$project/complete.log"
snapshot > "$project/after"
diff -u "$project/before" "$project/after"
[[ -z $(docker ps -aq --filter label=com.docker.compose.project=magelens-warden-e2e --filter label=com.docker.compose.service=runner) ]]
check_store
run_php php "${module#web/}/Test/MageLens/hooks.php" check-clean
echo 'Warden completed normal teardown after the project reservation was released.'
cd "$root/compose"
node "$root/tests/warden/verify.cjs" "$project/$module" "$runner"
