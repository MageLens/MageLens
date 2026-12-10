#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -euo pipefail

# The workflow gives the checkout copy and Magento's bind mount to Warden's UID.
root=$(cd "$(dirname "$0")/../.." && pwd)
project=$(mktemp -d "$WARDEN_HOME_DIR/shop-XXXXXXXX")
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
YAML
printf 'log_errors=On\nerror_log=/var/www/html/var/log/warden-e2e.log\n' > .warden/log.ini
printf 'WARDEN_DNSMASQ_ENABLE=0\nWARDEN_PHPMYADMIN_ENABLE=0\n' > "$WARDEN_HOME_DIR/.env"
cleanup() {
    local rc=$?
    trap - EXIT
    cd "$project" || exit 1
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
    exit "$rc"
}
trap cleanup EXIT
warden svc up -d
warden env up -d
run_php() { warden env exec -T php-fpm "$@"; }
url=https://app.magelens-warden.test/
end=$((SECONDS+150))
until run_php curl -fsS http://opensearch:9200/_cluster/health >/dev/null && warden env exec -T db mariadb-admin ping --silent -umagento -pmagento; do
    (( SECONDS < end )) || exit 1
    sleep 3
done
version=$(awk -F'"' '/^MAGEOS_VERSION:/ {print $2}' "$root/compose/dependencies.yaml")
run_php composer2 create-project --no-interaction --no-progress --prefer-dist --repository=https://repo.mage-os.org/ "mage-os/project-community-edition:$version" .
module=web/app/code/Vitalii/TodoList
mkdir -p "$module/Test/Playwright"
cp -R "$root/tests/fixtures/todo/module/." "$module/"
cp "$root/tests/warden/todo.spec.js" "$module/Test/Playwright/"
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
    run_php curl -kfSs "$url" > /dev/null || return 1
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
"$root/compose/bin/warden-coverage" "$project"
snapshot > "$project/after"
diff -u "$project/before" "$project/after"
[[ -z $(docker ps -aq --filter label=com.docker.compose.project=magelens-warden-e2e --filter label=com.docker.compose.service=runner) ]]
check_store
cd "$root/compose"
node "$root/tests/warden/verify.cjs" "$project/$module"
