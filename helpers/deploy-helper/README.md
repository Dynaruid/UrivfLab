# Urivf sample deployment

**English** | [한국어](README.ko.md)

Run `npm run deploy` from the repository root to choose a platform and a sample (Testbed3, Cupertino2, or ShallowWater). If a required workspace package is missing, the build runs `npm ci` at the repository root. It then builds the SDK and runs `npm install` in the app directory when the app needs an installation or update. [Repository setup](../../README.md#run-testbed-3)

To build and launch the macOS desktop app on a Mac with Xcode, run the following command.

```sh
npm run deploy -- --target macos --app Testbed3
```

To install on an iPhone, connect it to a Mac with Xcode and run the following command from the repository root.

```sh
npm run deploy -- --target ios --app Testbed3 --destination device
```

Use `--destination simulator` to run in the iOS Simulator.

In PowerShell, quote the `"--"` separator to pass options to the deployment helper.

```powershell
npm run deploy
npm run deploy "--" --list
npm run deploy "--" --target web --app Testbed3
npm run deploy "--" --target windows --app Testbed3 --no-launch
npm run deploy "--" --target linux --app Testbed3
npm run deploy "--" --target web --app ShallowWater --mode release
npm run deploy "--" --target android --destination emulator --list
npm run deploy "--" --target android --app Testbed3 --mode release
```

From another directory, run `node <path-to-UrivfLab>/helpers/deploy-helper/deploy.mjs` with the same options. Use `--target` and `--app` to skip their menus. A single available mobile destination is selected automatically. For several destinations, use the menu or pass the ID from `--list` to `--device`. Use `q` or Ctrl+C to cancel, and `--dry-run` to print the commands and output location. Mobile dry runs read the destination list before printing the plan.

After choosing an app, select **Debug** or **Release**. Press Enter for Release. Pass `--mode debug` or `--mode release` to skip the menu. In non-interactive terminals, the default is Debug for Android and Release elsewhere. Debug builds include frontend source maps and use an output directory ending in `-debug`. The paths below show Release output except where both modes are indicated.

| Platform | Build and run | `--no-launch` |
| --- | --- | --- |
| Web | Builds `.urivf/web/` and serves it on `127.0.0.1`. Opens the default browser after the server starts. | Serves the build with a URL you can open manually. |
| Windows | Builds the Tauri x64 EXE and NSIS installer under `.urivf/tauri/windows-x64/`. Runs the EXE and waits for its window to close. | Builds the packages and exits. |
| Linux | Builds the GTK executable and Debian package under the app's `.urivf/tauri/linux-<architecture>/` and opens the GTK window. On Windows the window opens through WSLg. | Builds both artifacts and exits. |
| macOS | Builds an `.app` and a `.dmg` under `.urivf/tauri/macos-<architecture>/` and launches the app. | Builds the packages and exits. |
| Android | Publishes an APK in `.urivf/tauri/android-<architecture>-<mode>/`. Verifies its build mode, ABI and signature, then installs and launches it on the selected device. Release APKs use the app's signing configuration, with the local Android debug key used for samples without signing configured. | Builds and installs the APK. |
| iOS | On macOS, builds the simulator app or signed device IPA under `.urivf/tauri/ios-<architecture>/`. Boots the selected simulator when needed, then installs and launches the app. | Builds and installs the app. |

- **Web.** See [Web preview](#web-preview) for the `web` shortcut and preview options.
- **Windows.** Install Visual Studio C++ x64 build tools, a Windows SDK, the Rust MSVC target, and WebView2. [Tauri platform setup](../../Urivf/sdk/tooling/cli/README.md#build-and-run-tauri)
- **Linux and WSL.** On Windows, the platform menu shows `linux (WSL)` when a Linux distribution is installed. The helper builds the frontend on Windows, then packages and runs the app in the default WSL distribution. Use `--target linux --list` to see distributions and `--wsl-distro Ubuntu` to select one. Install Linux Node.js 26 or later, npm, Rust, a C/C++ toolchain, GTK 3 and WebKitGTK 4.1 development packages, and Debian packaging tools in the distribution. WSLg or another Linux display is needed to open the window. Close the GTK window before redeploying the same app from a Windows drive. On a Linux host, the same `--target linux` command builds and runs locally.
- **macOS.** The helper defaults to `arm64` on Apple Silicon and `x64` on Intel. Use `--architecture` to override the default. Install the matching Rust target (`aarch64-apple-darwin` or `x86_64-apple-darwin`).
- **Android.** Set `JAVA_HOME`, `ANDROID_HOME`, and `NDK_HOME` for packaging. `--list` uses `ANDROID_HOME` or `ANDROID_SDK_ROOT`, with `adb` on `PATH` as a fallback. The helper reads the device ABI to choose `arm64` or `x64`. Use `--destination device` or `--destination emulator` to filter the list. Use `build -- --target android` to publish an APK and AAB for distribution. [Android setup](../../Urivf/sdk/tooling/cli/README.md#build-and-run-tauri)
- **iOS.** Install Xcode and the matching Rust target. Set up an iOS runtime for the simulator. For a physical iPhone, run `rustup target add aarch64-apple-ios` and enable Developer Mode on the device. Use `--destination simulator` or `--destination device` to filter the list. The helper picks `arm64` for a device and `arm64-sim` or `x64-sim` for a simulator according to the Mac CPU. [Tauri platform setup](../../Urivf/sdk/tooling/cli/README.md#build-and-run-tauri) · [Apple Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)

## Render profile

When the sample lists more than one profile in `urivf.renderProfiles`, the helper shows a **Render profiles** menu after the sample on every platform. Pass `--profile` with `ganesh-webgl2`, `palettev-webgpu`, `palettev-webgl2` or `graphite-webgpu` to skip it. The first entry is the app default, and Enter selects it. A sample with one profile and a non-interactive terminal without `--profile` use the app default. `--list` shows each sample's profiles. The samples list all four. The Skia of `graphite-webgpu` comes built in an npm package, so no build of a sample compiles Skia. [What the build needs](../../Urivf/engine/graphite-web/README.md#build-and-test)

- **Web.** The helper opens and prints the preview URL with `?profile=<id>`. The page uses the app default when the URL has no `profile`. Build only does not take a profile, because the published build is the same for every profile.
- **Tauri.** The build opens every app window at `index.html?profile=<id>` and records the profile in the package's `package.json`. `urivf run` refuses a package built with a different profile, so changing the profile rebuilds the native package. On Linux from Windows, the profile is passed to the build in WSL.

```powershell
npm run deploy "--" --target windows --app Cupertino2 --profile palettev-webgpu
npm run deploy "--" --target android --app Testbed3 --mode debug --profile palettev-webgl2
npm run deploy "--" --target web --app Testbed3 --mode release --profile graphite-webgpu
```

[Render profiles](../../Urivf/sdk/tooling/cli/README.md#web-rendering-and-cross-origin-isolation)

## Web preview

Pass `web` to go directly to the Web action menu and choose **Run on localhost**, **Cloudflare Quick Tunnel**, **ngrok tunnel**, or **Build only**. For localhost or build only, choose a sample and build mode or pass `--app` and `--mode`. The localhost server serves the published build on `127.0.0.1` and opens the default browser. Use `--no-launch` to print the URL and keep serving for manual access. Ctrl+C stops the local server and the helper.

```powershell
npm run deploy "--" web
npm run deploy "--" web --app Testbed3 --mode release
npm run deploy "--" web --app Testbed3 --mode debug --port 4173 --base /demo/ --no-launch
npm run deploy "--" web --app Testbed3 --mode release --build-only
npm run deploy "--" web --app Testbed3 --mode release --profile palettev-webgpu
```

**Build only** (`--build-only`) writes the app's `.urivf/web/` for Release or `.urivf/web-debug/` for Debug, then exits. The default local preview port is `0`, which chooses a free port. The default path is `/`. Use `web --list` to see the samples and actions, and `web --dry-run` to print the plan for a selected sample. You can also pass `web` to `node helpers/deploy-helper/deploy.mjs`.

### Public HTTPS tunnel

Choose **Cloudflare Quick Tunnel** in the menu or pass `--tunnel`. The tunnel tool publishes the selected sample in Release mode at `/` and prints a public HTTPS URL. The helper opens the URL unless you pass `--no-launch`. The tunnel requires PowerShell 7 and Docker in Linux container mode. [Tunnel setup and management](tunnel/README.md)

```powershell
npm run deploy "--" web --app Testbed3 --tunnel
npm run deploy "--" web --app Testbed3 --tunnel --profile palettev-webgl2
```

If the Quick Tunnel URL does not answer, choose **ngrok tunnel** or pass `--ngrok`. It serves the same build and needs the authtoken of an ngrok account. Copy `tunnel/.env.example` to `tunnel/.env` once and put the [authtoken](https://dashboard.ngrok.com/get-started/your-authtoken) after `NGROK_AUTHTOKEN=`. Git ignores `.env`. With a free account, the browser shows an ngrok warning page on the first visit. Choose **Visit Site** to open the app.

```powershell
Copy-Item helpers/deploy-helper/tunnel/.env.example helpers/deploy-helper/tunnel/.env
npm run deploy "--" web --app Testbed3 --ngrok
```

The helper stays in the terminal while the tunnel runs. Press Ctrl+C in that terminal to remove the containers, network, and URL file. Anyone with the HTTPS URL can access the sample while the tunnel runs. Use `--port` to set the Nginx port on `127.0.0.1`.

## Signing for physical iOS devices

After you pick a physical device, the helper checks the Mac Keychain for development signing teams. It shows each team's name and Team ID when several are available and automatically selects a single team. To skip the menu, specify `--development-team`, set `APPLE_DEVELOPMENT_TEAM`, or set `bundle.iOS.developmentTeam` in the app's `ios/tauri.conf.json`. The helper looks for those settings in that order. [Tauri iOS signing setup](https://v2.tauri.app/distribute/sign/ios/)

```sh
npm run deploy -- --target ios --app Testbed3 --destination device --development-team ABCDE12345
```
