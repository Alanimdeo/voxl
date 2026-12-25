#!/usr/bin/env bash
# One-time setup for stable macOS TCC grants across rebuilds: creates a
# dedicated signing keychain holding a self-signed code-signing certificate
# ("Voxl Local Code Signing"), so scripts/macos-dev.sh can re-sign every build
# with the same identity. Plain `cargo build` produces an ad-hoc (linker-signed)
# binary whose cdhash changes on every relink, and TCC keys ad-hoc apps by
# cdhash, so Screen Recording / Accessibility grants are lost each rebuild.
# Signing with a stable identifier + certificate leaf keeps the designated
# requirement identical across rebuilds, and the grants survive.
#
# A random keychain password is generated and stored in
# ~/.config/voxl/signing-keychain-password (mode 0600) so builds never prompt;
# anyone already logged in as this user can sign with it, which only affects
# TCC grants on this machine. Set VOXL_KEYCHAIN_PASSWORD to use your own
# password instead (then export the same value when building). The keychain
# lives in ~/.config/voxl, not ~/Library/Keychains: shells without a desktop
# session (CI, agents) cannot use private keys from keychains there
# (codesign fails with errSecInternalComponent), while a plain file works.
# Env overrides:
#   VOXL_SIGNING_IDENTITY        certificate name (default "Voxl Local Code Signing")
#   VOXL_SIGNING_KEYCHAIN        keychain path (default ~/.config/voxl/signing.keychain-db)
#   VOXL_KEYCHAIN_PASSWORD       keychain password (default: the password file)
#   VOXL_SIGNING_PASSWORD_FILE   where the generated password lives
set -euo pipefail

IDENTITY=${VOXL_SIGNING_IDENTITY:-Voxl Local Code Signing}
KC=${VOXL_SIGNING_KEYCHAIN:-$HOME/.config/voxl/signing.keychain-db}
PW_FILE=${VOXL_SIGNING_PASSWORD_FILE:-$HOME/.config/voxl/signing-keychain-password}
KC_PASSWORD=${VOXL_KEYCHAIN_PASSWORD:-}
if [[ -z $KC_PASSWORD && -r $PW_FILE ]]; then
	KC_PASSWORD=$(cat "$PW_FILE")
fi

# codesign finds identities only in keychains on the search list; put ours
# first, keeping whatever else was listed (without duplicates).
ensure_listed() {
	local listed="" line kc
	while IFS= read -r line; do
		kc=${line//[\" ]/}
		[[ $kc == "$KC" ]] && continue
		listed="$listed $kc"
	done < <(security list-keychains -d user)
	# shellcheck disable=SC2086 # word splitting of the path list is intended
	security list-keychains -s "$KC" $listed >/dev/null
}

identity_hash() {
	security find-identity -p codesigning "$KC" 2>/dev/null |
		grep -F "\"$IDENTITY\"" | grep -oE '[A-F0-9]{40}' | head -n 1 || true
}

if [[ -f $KC ]]; then
	if ! security unlock-keychain -p "$KC_PASSWORD" "$KC" 2>/dev/null; then
		echo "error: $KC exists but does not unlock with VOXL_KEYCHAIN_PASSWORD." >&2
		echo "Set the password it was created with, or delete the keychain and re-run." >&2
		exit 1
	fi
	if [[ -n $(identity_hash) ]]; then
		ensure_listed
		echo "identity \"$IDENTITY\" already in $KC"
		exit 0
	fi
else
	if [[ -z $KC_PASSWORD ]]; then
		KC_PASSWORD=$(openssl rand -hex 32)
		install -d -m 700 "$(dirname "$PW_FILE")"
		(umask 077; printf '%s\n' "$KC_PASSWORD" >"$PW_FILE")
		echo "keychain password written to $PW_FILE"
	fi
	install -d -m 700 "$(dirname "$KC")"
	security create-keychain -p "$KC_PASSWORD" "$KC"
	security unlock-keychain -p "$KC_PASSWORD" "$KC"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
	-keyout "$tmp/signing.key" -out "$tmp/signing.crt" \
	-subj "/CN=$IDENTITY" \
	-addext "keyUsage=digitalSignature" \
	-addext "extendedKeyUsage=codeSigning" \
	-addext "basicConstraints=critical,CA:false" 2>/dev/null
# Legacy PKCS#12: macOS `security import` rejects the AES-based defaults of
# modern OpenSSL ("MAC verification failed").
openssl pkcs12 -legacy -export -inkey "$tmp/signing.key" -in "$tmp/signing.crt" \
	-out "$tmp/signing.p12" -passout pass:voxl-tmp-import 2>/dev/null
# -A: any process of this user may use the key, so builds never prompt.
security import "$tmp/signing.p12" -P voxl-tmp-import -A -k "$KC"

ensure_listed
echo "created identity \"$IDENTITY\" in $KC"
security find-identity -p codesigning "$KC"
