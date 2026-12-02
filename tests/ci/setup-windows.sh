#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Invoked as root inside WSL2 on the actual windows-latest hosted VM.
set -euo pipefail
repository=$1
sha=$2
[[ "$repository" == MageLens/MageLens && "$sha" =~ ^[0-9a-f]{40}$ ]]
export DEBIAN_FRONTEND=noninteractive
# Use the Ubuntu archive mirror for Azure while retaining the distribution's
# suites, signing key and package verification.
for sources in /etc/apt/sources.list /etc/apt/sources.list.d/*.{list,sources}; do
    [[ -f "$sources" ]] || continue
    sed -i -E 's#https?://(archive|security)\.ubuntu\.com/ubuntu#https://azure.archive.ubuntu.com/ubuntu#g' "$sources"
done
apt_options=(-o Acquire::https::Timeout=20 -o Acquire::Retries=3)
printf 'Refreshing Ubuntu package indexes\n'
apt-get "${apt_options[@]}" update --error-on=any
printf 'Installing the Linux container engine and checkout tools\n'
apt-get "${apt_options[@]}" install -y --no-install-recommends docker.io docker-compose-v2 docker-buildx git wget curl ca-certificates xz-utils
# The harness must run with a non-root application UID.
if ! id magelens >/dev/null 2>&1; then useradd --create-home --shell /bin/bash magelens; fi
usermod -aG docker magelens
printf 'Starting the Linux container engine\n'
service docker start
mkdir -p /tmp/magelens-ci
chown magelens:magelens /tmp/magelens-ci
# Host Node runs orchestration only; application Node remains pinned by dependencies.yaml.
printf 'Downloading the pinned orchestration Node.js runtime\n'
curl_options=(-fsSL --retry 3 --retry-max-time 120 --connect-timeout 15 --max-time 90)
curl "${curl_options[@]}" https://nodejs.org/dist/v24.22.3/node-v24.22.3-linux-x64.tar.xz -o /tmp/magelens-node.tar.xz
curl "${curl_options[@]}" https://nodejs.org/dist/v24.22.3/SHASUMS256.txt -o /tmp/magelens-node-shas
(cd /tmp; mv magelens-node.tar.xz node-v24.22.3-linux-x64.tar.xz; grep ' node-v24.22.3-linux-x64.tar.xz$' magelens-node-shas | sha256sum -c -; tar -xJf node-v24.22.3-linux-x64.tar.xz --strip-components=1 -C /usr/local; rm node-v24.22.3-linux-x64.tar.xz magelens-node-shas)
printf 'Checking out the exact CI candidate\n'
git init /home/magelens/project
git -C /home/magelens/project remote add origin "https://github.com/$repository.git"
git -C /home/magelens/project fetch --depth=1 origin "$sha"
git -C /home/magelens/project checkout --detach FETCH_HEAD
[[ "$(git -C /home/magelens/project rev-parse HEAD)" == "$sha" ]]
chown -R magelens:magelens /home/magelens/project
