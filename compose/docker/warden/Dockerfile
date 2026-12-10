# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
ARG WARDEN_PHP_IMAGE
FROM ${WARDEN_PHP_IMAGE} AS extensions
USER root
ARG PCOV_VERSION
ARG OPENTELEMETRY_VERSION
ARG OPENTELEMETRY_SHA256
WORKDIR /tmp
RUN dnf install -y php-devel gcc make autoconf diffutils tar gzip && dnf clean all
RUN curl -fsSL --retry 3 "https://codeload.github.com/MageLens/PCOV/tar.gz/refs/tags/v${PCOV_VERSION}" -o pcov.tgz \
    && mkdir pcov && tar xzf pcov.tgz -C pcov --strip-components=1 && cd pcov \
    && phpize && ./configure && make -j2 && make install \
    && cp -R tools /opt/pcov-tools && cd .. && rm -rf pcov pcov.tgz \
    && mkdir -p /opt/warden-extensions && cp "$(php-config --extension-dir)/pcov.so" /opt/warden-extensions/
RUN curl -fsSL --retry 3 "https://pecl.php.net/get/opentelemetry-${OPENTELEMETRY_VERSION}.tgz" -o otel.tgz \
    && echo "$OPENTELEMETRY_SHA256  otel.tgz" | sha256sum -c - \
    && mkdir otel && tar xzf otel.tgz -C otel --strip-components=1 && cd otel \
    && phpize && ./configure && make -j2 && make install && cd .. && rm -rf otel otel.tgz \
    && cp "$(php-config --extension-dir)/opentelemetry.so" /opt/warden-extensions/

# Installing php-devel can upgrade PHP RPMs and reset Warden's session-directory
# permissions. Only carry the compiled modules into the store's original image.
FROM ${WARDEN_PHP_IMAGE}
USER root
ARG PCOV_VERSION
ARG OPENTELEMETRY_VERSION
ARG MAGERUN_VERSION
ARG MAGERUN_SHA256
COPY --from=extensions /opt/pcov-tools/ /opt/pcov-tools/
COPY --from=extensions /opt/warden-extensions/ /tmp/warden-extensions/
RUN ext_dir=$(php -r 'echo ini_get("extension_dir");') \
    && cp /tmp/warden-extensions/*.so "$ext_dir/" && rm -r /tmp/warden-extensions \
    && (php -m | grep -qix pcov || echo 'extension=pcov.so' > /etc/php.d/50-magelens-pcov.ini) \
    && (php -m | grep -qix opentelemetry || echo 'extension=opentelemetry.so' > /etc/php.d/51-magelens-otel.ini) \
    && php -r 'exit(phpversion("pcov") === $argv[1] && function_exists("pcov\\export") && phpversion("opentelemetry") === $argv[2] ? 0 : 1);' "$PCOV_VERSION" "$OPENTELEMETRY_VERSION"
COPY docker/php/composer.json docker/php/composer.lock /opt/report/
RUN COMPOSER_ALLOW_SUPERUSER=1 composer2 --working-dir=/opt/report install --no-dev --no-interaction --prefer-dist
COPY docker/php/coverage.ini /etc/php.d/98-magelens.ini
COPY docker/php/collect.php docker/php/php-layout-compatibility.php docker/php/collection.php /opt/application/
RUN printf '\n[www]\nphp_admin_value[auto_prepend_file] = /opt/application/collect.php\npm = static\npm.max_children = 1\n' > /etc/php-fpm.d/zz-magelens.conf \
    && curl -fsSL --retry 3 "https://files.magerun.net/n98-magerun2-$MAGERUN_VERSION.phar" -o /opt/application/magerun.phar \
    && echo "$MAGERUN_SHA256  /opt/application/magerun.phar" | sha256sum -c -
WORKDIR /var/www/html
ENV MAGELENS_MAGERUN_PHAR=/opt/application/magerun.phar
ARG WARDEN_RUNTIME_USER
USER ${WARDEN_RUNTIME_USER}
