#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${RUNNER_TEMP:?Use a private temporary directory on the macOS runner}"
: "${IOS_DISTRIBUTION_P12_BASE64:?Set the Apple Distribution certificate secret}"
: "${IOS_DISTRIBUTION_P12_PASSWORD:?Set the distribution certificate password secret}"
: "${IOS_APPSTORE_PROFILE_BASE64:?Set the App Store provisioning profile secret}"
: "${IOS_TEAM_ID:?Set the Apple Developer team ID}"
: "${IOS_VERSION:?Set an App Store marketing version}"
: "${IOS_BUILD_NUMBER:?Set an unused App Store Connect build number}"

bundle=com.everjoy.lawndry
if ! [[ "$IOS_TEAM_ID" =~ ^[A-Z0-9]{10}$ && "$IOS_VERSION" =~ ^[0-9]+(\.[0-9]+){1,2}$ && "$IOS_BUILD_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
    echo "Check team ID, marketing version and build number." >&2
    exit 1
fi

output="$RUNNER_TEMP/everjoy-ios-release"
mkdir "$output"
private_dir="$(mktemp -d "$RUNNER_TEMP/everjoy-ios-signing.XXXXXXXX")"
keychain="$private_dir/signing.keychain-db"
profile_destination=""
cleanup() {
    security delete-keychain "$keychain" >/dev/null 2>&1 || true
    if [[ -n "$profile_destination" ]]; then rm -f "$profile_destination"; fi
    rm -rf "$private_dir"
}
trap cleanup EXIT

printf '%s' "$IOS_DISTRIBUTION_P12_BASE64" | base64 -D > "$private_dir/distribution.p12"
printf '%s' "$IOS_APPSTORE_PROFILE_BASE64" | base64 -D > "$private_dir/appstore.mobileprovision"
security cms -D -i "$private_dir/appstore.mobileprovision" > "$private_dir/profile.plist"
python3 - "$private_dir/profile.plist" "$IOS_TEAM_ID" "$bundle" <<'PY'
import datetime
import plistlib
import sys

with open(sys.argv[1], "rb") as source:
    profile = plistlib.load(source)
team, bundle = sys.argv[2:]
entitlements = profile["Entitlements"]
expires = profile["ExpirationDate"]
if expires.tzinfo is None:
    expires = expires.replace(tzinfo=datetime.timezone.utc)
if (team not in profile["TeamIdentifier"]
        or not any(entitlements.get("application-identifier") == f"{prefix}.{bundle}"
                   for prefix in profile["ApplicationIdentifierPrefix"])
        or entitlements.get("aps-environment") != "production"
        or entitlements.get("get-task-allow", False)
        or not entitlements.get("beta-reports-active", False)
        or profile.get("ProvisionedDevices")
        or profile.get("ProvisionsAllDevices")
        or expires <= datetime.datetime.now(datetime.timezone.utc)):
    sys.exit("Use an unexpired App Store profile for Everjoy with production Push Notifications enabled.")
PY
uuid="$(plutil -extract UUID raw -o - "$private_dir/profile.plist")"
profile_name="$(plutil -extract Name raw -o - "$private_dir/profile.plist")"
profiles="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
mkdir -p "$profiles"
test ! -e "$profiles/$uuid.mobileprovision"
profile_destination="$profiles/$uuid.mobileprovision"
cp "$private_dir/appstore.mobileprovision" "$profile_destination"

keychain_password="$(openssl rand -hex 32)"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security list-keychains -d user -s "$keychain"
security import "$private_dir/distribution.p12" -k "$keychain" -P "$IOS_DISTRIBUTION_P12_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null
security find-identity -v -p codesigning "$keychain" | grep -q '"Apple Distribution:'

archive="$output/Everjoy.xcarchive"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
    -destination 'generic/platform=iOS' -archivePath "$archive" \
    CODE_SIGN_STYLE=Manual "DEVELOPMENT_TEAM=$IOS_TEAM_ID" \
    'CODE_SIGN_IDENTITY=Apple Distribution' "PROVISIONING_PROFILE_SPECIFIER=$profile_name" \
    "MARKETING_VERSION=$IOS_VERSION" "CURRENT_PROJECT_VERSION=$IOS_BUILD_NUMBER" archive

python3 - "$private_dir/export.plist" "$IOS_TEAM_ID" "$bundle" "$profile_name" <<'PY'
import plistlib
import sys

destination, team, bundle, profile = sys.argv[1:]
with open(destination, "wb") as target:
    plistlib.dump({
        "method": "app-store-connect",
        "signingStyle": "manual",
        "teamID": team,
        "signingCertificate": "Apple Distribution",
        "provisioningProfiles": {bundle: profile},
        "manageAppVersionAndBuildNumber": False,
        "destination": "export",
    }, target)
PY
xcodebuild -exportArchive -archivePath "$archive" \
    -exportPath "$output/export" -exportOptionsPlist "$private_dir/export.plist"

ipas=("$output/export/"*.ipa)
test "${#ipas[@]}" -eq 1
test -f "${ipas[0]}"
ditto -x -k "${ipas[0]}" "$private_dir/app"
apps=("$private_dir/app/Payload/"*.app)
test "${#apps[@]}" -eq 1
test -d "${apps[0]}"
codesign --verify --deep --strict "${apps[0]}"
codesign -d --entitlements - "${apps[0]}" > "$private_dir/entitlements.plist"
test "$(plutil -extract aps-environment raw -o - "$private_dir/entitlements.plist")" = production
test "$(plutil -extract CFBundleIdentifier raw -o - "${apps[0]}/Info.plist")" = "$bundle"
test "$(plutil -extract CFBundleShortVersionString raw -o - "${apps[0]}/Info.plist")" = "$IOS_VERSION"
test "$(plutil -extract CFBundleVersion raw -o - "${apps[0]}/Info.plist")" = "$IOS_BUILD_NUMBER"
shasum -a 256 "${ipas[0]}"
