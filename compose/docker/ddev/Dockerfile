# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
# DDEV appends this file to its web image recipe as .ddev/web-build/Dockerfile.magelens during a
# MageLens coverage run; bin/ddev-coverage prepends the pinned versions as ARG defaults.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        "php${DDEV_PHP_VERSION}-dev" build-essential autoconf patch \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /tmp
COPY magelens/fetch-php-coverage.sh /tmp/
RUN sh /tmp/fetch-php-coverage.sh
RUN PHP_BIN="php${DDEV_PHP_VERSION}" PHPIZE="phpize${DDEV_PHP_VERSION}" PHP_CONFIG="php-config${DDEV_PHP_VERSION}" \
        sh /opt/php-coverage/build-pcov.sh /opt/pcov \
    && cp /opt/pcov/pcov.so "$(php-config${DDEV_PHP_VERSION} --extension-dir)/" \
    && ln -s /opt/pcov/tools /opt/pcov-tools
COPY magelens/opentelemetry-receiver-filter.patch /tmp/opentelemetry-receiver-filter.patch
RUN curl -fsSL --retry 3 "https://pecl.php.net/get/opentelemetry-${OPENTELEMETRY_VERSION}.tgz" -o otel.tgz \
    && echo "$OPENTELEMETRY_SHA256  otel.tgz" | sha256sum -c - \
    && mkdir otel && tar xzf otel.tgz -C otel --strip-components=1 && cd otel \
    && sha256sum /tmp/opentelemetry-receiver-filter.patch \
    && patch --fuzz=0 -p1 < /tmp/opentelemetry-receiver-filter.patch \
    && "phpize${DDEV_PHP_VERSION}" && ./configure --with-php-config="php-config${DDEV_PHP_VERSION}" && make -j2 && make install \
    && cd .. && rm -r otel otel.tgz opentelemetry-receiver-filter.patch
# Separate module files: replacing a pcov.ini that another package owns would unload the extension.
RUN php="php${DDEV_PHP_VERSION}" \
    && for module in pcov opentelemetry; do \
        "$php" -m | grep -qix "$module" || { echo "extension=$module.so" > "/etc/php/${DDEV_PHP_VERSION}/mods-available/magelens-$module.ini" \
            && phpenmod -v "${DDEV_PHP_VERSION}" "magelens-$module"; }; \
    done \
    && "$php" -r 'exit(function_exists("pcov\\export") && phpversion("opentelemetry") === $argv[1] && function_exists("OpenTelemetry\\Instrumentation\\hook_post_for_receiver") ? 0 : 1);' "$OPENTELEMETRY_VERSION"
RUN probe=$(mktemp -d) \
    && printf '<?php return 1;\n' > "$probe/source.php" \
    && "php${DDEV_PHP_VERSION}" -d pcov.enabled=1 -d "pcov.directory=$probe" -r ' \
        require "/opt/pcov-tools/pcov_record_loader.php"; \
        $source = "$argv[1]/source.php"; \
        $record = "$argv[1]/probe.pcov"; \
        pcov\start(); \
        require $source; \
        pcov\stop(); \
        if (pcov\export($record, null, str_repeat("0", 64)) === false \
            || (pcov_record_load($record)["records"][$source][1] ?? 0) !== 1) { \
            throw new RuntimeException("PCOV could not round-trip an executed line on DDEV PHP " . PHP_VERSION); \
        }' "$probe" \
    && rm -r "$probe"
RUN install -d -m 0755 /opt/application /opt/report
RUN cp /opt/php-coverage/composer.json /opt/php-coverage/composer.lock /opt/report/ \
    && COMPOSER_ALLOW_SUPERUSER=1 "php${DDEV_PHP_VERSION}" /usr/local/bin/composer --working-dir=/opt/report install --no-dev --no-plugins --no-scripts --no-interaction --prefer-dist \
    && "php${DDEV_PHP_VERSION}" /opt/php-coverage/verify.php /opt/report/vendor/autoload.php
COPY --chmod=0644 magelens/coverage.ini /etc/php/${DDEV_PHP_VERSION}/fpm/conf.d/98-magelens.ini
COPY --chmod=0644 magelens/coverage.ini /etc/php/${DDEV_PHP_VERSION}/cli/conf.d/98-magelens.ini
COPY --chmod=0644 magelens/collect.php magelens/php-layout-compatibility.php magelens/collection.php /opt/application/
RUN printf '\n[www]\nphp_admin_value[auto_prepend_file] = /opt/application/collect.php\npm = static\npm.max_children = 1\n' \
        > "/etc/php/${DDEV_PHP_VERSION}/fpm/pool.d/zz-magelens.conf" \
    && curl -fsSL --retry 3 "https://files.magerun.net/n98-magerun2-$MAGERUN_VERSION.phar" -o /opt/application/magerun.phar \
    && echo "$MAGERUN_SHA256  /opt/application/magerun.phar" | sha256sum -c - \
    && chmod 0644 /opt/application/magerun.phar
ENV MAGELENS_MAGERUN_PHAR=/opt/application/magerun.phar
LABEL org.magelens.ddev=coverage
WORKDIR /var/www/html
