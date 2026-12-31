# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
ARG WARDEN_PHP_IMAGE
FROM ${WARDEN_PHP_IMAGE} AS extensions
USER root
ARG OPENTELEMETRY_VERSION
ARG OPENTELEMETRY_SHA256
WORKDIR /tmp
# Asking DNF for an installed gcc also upgrades the rest of the toolchain.
RUN set -e; set --; \
    for package in gcc make autoconf diffutils patch tar gzip; do \
        rpm -q --quiet "$package" || set -- "$@" "$package"; \
    done; \
    if [ "$#" -gt 0 ]; then dnf install -y "$@"; dnf clean all; fi
# Remi rotates old php-devel RPMs out of the repository. PCOV needs headers
# matching the store's exact PHP patch, so install only the release's build tools.
ENV PATH="/opt/php-build/bin:${PATH}"
RUN version=$(php -r 'echo PHP_VERSION;') \
    && curl -fsSL --retry 3 "https://www.php.net/releases/index.php?json&version=$version" -o release.json \
    && php -r '\
        $release = json_decode(file_get_contents("release.json"), true, flags: JSON_THROW_ON_ERROR); \
        $archive = "php-" . PHP_VERSION . ".tar.gz"; \
        $hash = array_column($release["source"], "sha256", "filename")[$archive] ?? throw new RuntimeException($archive); \
        echo $hash, "  php.tgz\n";' > php.sha256 \
    && curl -fsSL --retry 3 "https://www.php.net/distributions/php-$version.tar.gz" -o php.tgz \
    && sha256sum -c php.sha256 \
    && tar xzf php.tgz && cd "php-$version" \
    && ./configure --prefix=/opt/php-build --disable-all --disable-cgi --disable-phpdbg \
    && make install-build install-headers install-programs \
    && test "$(php-config --version)" = "$version"
ARG CORE_VERSION
ARG CORE_ARCHIVE_URL
ARG CORE_SHA512
COPY docker/php/fetch-php-coverage.sh /tmp/
RUN sh /tmp/fetch-php-coverage.sh
RUN sh /opt/php-coverage/build-pcov.sh /opt/warden-extensions
COPY docker/php/opentelemetry-receiver-filter.patch /tmp/opentelemetry-receiver-filter.patch
RUN curl -fsSL --retry 3 "https://pecl.php.net/get/opentelemetry-${OPENTELEMETRY_VERSION}.tgz" -o otel.tgz \
    && echo "$OPENTELEMETRY_SHA256  otel.tgz" | sha256sum -c - \
    && mkdir otel && tar xzf otel.tgz -C otel --strip-components=1 && cd otel \
    && sha256sum /tmp/opentelemetry-receiver-filter.patch \
    && patch --fuzz=0 -p1 < /tmp/opentelemetry-receiver-filter.patch \
    && phpize && ./configure && make -j2 && make install && cd .. && rm -rf otel otel.tgz \
    && cp "$(php-config --extension-dir)/opentelemetry.so" /opt/warden-extensions/

# Preserve the store's original PHP packages and session-directory permissions.
FROM ${WARDEN_PHP_IMAGE}
USER root
ARG OPENTELEMETRY_VERSION
ARG MAGERUN_VERSION
ARG MAGERUN_SHA256
COPY --from=extensions /opt/php-coverage/ /opt/php-coverage/
COPY --from=extensions /opt/warden-extensions/tools/ /opt/pcov-tools/
COPY --from=extensions /opt/warden-extensions/*.so /tmp/warden-extensions/
RUN ext_dir=$(php -r 'echo ini_get("extension_dir");') \
    && cp /tmp/warden-extensions/*.so "$ext_dir/" && rm -r /tmp/warden-extensions \
    && (php -m | grep -qix pcov || echo 'extension=pcov.so' > /etc/php.d/50-magelens-pcov.ini) \
    && (php -m | grep -qix opentelemetry || echo 'extension=opentelemetry.so' > /etc/php.d/51-magelens-otel.ini) \
    && php -r 'exit(function_exists("pcov\\export") && phpversion("opentelemetry") === $argv[1] && function_exists("OpenTelemetry\\Instrumentation\\hook_post_for_receiver") ? 0 : 1);' "$OPENTELEMETRY_VERSION"
RUN install -d -m 0755 /opt/application
RUN PCOV_TOOLS=/opt/pcov-tools sh /opt/php-coverage/install-report.sh /opt/report composer2
COPY --chmod=0644 docker/php/coverage.ini /etc/php.d/98-magelens.ini
COPY --chmod=0644 docker/php/collect.php docker/php/php-layout-compatibility.php docker/php/collection.php /opt/application/
RUN printf '\n[www]\nphp_admin_value[auto_prepend_file] = /opt/application/collect.php\npm = static\npm.max_children = 1\n' > /etc/php-fpm.d/zz-magelens.conf \
    && curl -fsSL --retry 3 "https://files.magerun.net/n98-magerun2-$MAGERUN_VERSION.phar" -o /opt/application/magerun.phar \
    && echo "$MAGERUN_SHA256  /opt/application/magerun.phar" | sha256sum -c -
WORKDIR /var/www/html
ENV MAGELENS_MAGERUN_PHAR=/opt/application/magerun.phar
ARG WARDEN_RUNTIME_USER
USER ${WARDEN_RUNTIME_USER}
RUN test -r /opt/application/collect.php && test -r /opt/application/php-layout-compatibility.php \
    && test -r /opt/application/collection.php && test -r /etc/php.d/98-magelens.ini \
    && php -r 'require "/opt/report/vendor/autoload.php"; require "/opt/pcov-tools/pcov_record_loader.php";'
