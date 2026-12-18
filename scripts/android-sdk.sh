# Source this before installing SDK packages. Keep sdkmanager and avdmanager
# on the same tools revision, including in subsequent GitHub Actions steps.
tools="$ANDROID_HOME/cmdline-tools/latest"
if ! grep -Fxq 'Pkg.Revision=24.0' "$tools/source.properties"; then
    "$tools/bin/sdkmanager" "cmdline-tools;24.0"
    tools="$ANDROID_HOME/cmdline-tools/24.0"
fi
grep -Fxq 'Pkg.Revision=24.0' "$tools/source.properties"
export PATH="$tools/bin:$PATH"
echo "$tools/bin" >> "$GITHUB_PATH"
