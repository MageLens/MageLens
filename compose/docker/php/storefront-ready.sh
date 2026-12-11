#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Run inside the restored PHP container so service startup time
# does not count against the storefront's readiness deadline.
set -euo pipefail

storefront_authority() {
    local url=${1,,} authority
    [[ "$url" == https://* ]] || return 1
    authority=${url#https://}
    authority=${authority%%[/?#]*}
    [[ -n "$authority" && "$authority" != *@* ]] || return 1
    printf '%s\n' "${authority%:443}"
}

url=$1
authority=$(storefront_authority "$url")
deadline=$((SECONDS + ${3:-30}))
status=000
# Container health can pass before the router has picked up the new web container.
while (( SECONDS < deadline )); do
    target=$url
    for (( redirects=0; redirects<=5 && SECONDS<deadline; redirects++ )); do
        timeout=$((deadline - SECONDS))
        (( timeout <= 8 )) || timeout=8
        # Curl resolves relative Location headers. Check the destination before requesting it.
        result=$(curl -q -ksS --proto '=https' --connect-timeout 3 --max-time "$timeout" -o /dev/null \
            -w '%{http_code}\t%{redirect_url}' -- "$target" 2>/dev/null) || result=000
        IFS=$'\t' read -r status location <<< "$result"
        case "$status" in
            2[0-9][0-9]) exit 0 ;;
            301|302|303|307|308)
                [[ $(storefront_authority "$location") == "$authority" ]] || break
                target=$location ;;
            *) break ;;
        esac
    done
    if (( SECONDS < deadline )); then sleep 1; fi
done
printf 'The restored %s storefront did not become ready (HTTP %s).\n' "$2" "$status" >&2
exit 1
