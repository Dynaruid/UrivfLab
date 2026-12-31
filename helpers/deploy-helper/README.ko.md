# Urivf 샘플 배포

[English](README.md) | **한국어**

저장소 루트에서 `npm run deploy`를 실행해 플랫폼과 샘플(Testbed3, Cupertino2, ShallowWater)을 선택합니다. 빌드에 필요한 워크스페이스 패키지가 없으면 루트에서 `npm ci`를 실행합니다. 이어서 SDK를 빌드하고, 앱 의존성을 설치하거나 갱신해야 할 때는 앱 디렉터리에서 `npm install`을 실행합니다. [저장소 준비 절차](../../README.ko.md#testbed-3-실행)

Xcode가 설치된 Mac에서 macOS 데스크톱 앱을 빌드하고 실행하려면 다음 명령을 사용합니다.

```sh
npm run deploy -- --target macos --app Testbed3
```

아이폰에 설치하려면 Xcode가 설치된 Mac에 아이폰을 연결하고 저장소 루트에서 실행합니다.

```sh
npm run deploy -- --target ios --app Testbed3 --destination device
```

iOS 시뮬레이터에서 실행하려면 `--destination simulator`를 사용합니다.

PowerShell에서는 배포 옵션이 헬퍼에 전달되도록 구분자를 `"--"`로 감쌉니다.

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

다른 작업 폴더에서는 `node <UrivfLab 경로>/helpers/deploy-helper/deploy.mjs`에 같은 옵션을 넘깁니다. `--target`과 `--app`을 지정하면 해당 선택 메뉴를 건너뜁니다. 사용할 수 있는 모바일 기기가 하나면 자동으로 선택합니다. 여러 대가 연결됐으면 메뉴에서 선택하거나 `--list`에 나온 ID를 `--device`에 넘깁니다. `q` 또는 Ctrl+C로 취소할 수 있습니다. `--dry-run`은 명령과 산출물 경로를 출력하며, 모바일에서는 먼저 기기 목록을 조회합니다.

앱을 고른 다음 **Debug** 또는 **Release**를 선택합니다. Enter만 누르면 Release입니다. `--mode debug` 또는 `--mode release`로 메뉴를 건너뜁니다. 비대화형 실행에서 모드를 생략하면 Android는 Debug, 나머지 플랫폼은 Release입니다. Web과 네이티브 Debug 빌드는 소스 맵을 포함하며 출력 디렉터리에 `-debug`가 붙습니다. 아래 경로는 Android를 제외하면 Release 기준입니다.

| 플랫폼 | 빌드와 실행 | `--no-launch` 사용 시 |
| --- | --- | --- |
| Web | `.urivf/web/`에 게시한 뒤 `127.0.0.1`에서 제공하고 기본 브라우저를 엽니다. | 서버를 시작하고 직접 열 수 있는 URL을 출력합니다. |
| Windows | `.urivf/tauri/windows-x64/`에 Tauri x64 EXE와 NSIS 설치 파일을 생성하고, 실행한 앱 창을 닫을 때까지 기다립니다. | 패키지 생성 후 종료합니다. |
| Linux | 앱의 `.urivf/tauri/linux-<아키텍처>/`에 GTK 실행 파일과 Debian 패키지를 만들고 GTK 창을 엽니다. Windows에서는 WSLg로 창이 열립니다. | 두 파일을 빌드하고 종료합니다. |
| macOS | `.urivf/tauri/macos-<아키텍처>/`에 `.app`과 `.dmg`를 생성하고 앱을 실행합니다. | 패키지 생성 후 종료합니다. |
| Android | `.urivf/tauri/android-<아키텍처>-<모드>/`에 APK를 게시합니다. 빌드 모드, ABI, 서명을 확인하고 선택한 기기에 설치해 실행합니다. Release APK는 앱의 서명 설정을 사용하며, 설정이 없는 샘플은 로컬 설치용으로 Android 개발 키를 사용합니다. | APK를 빌드해 설치합니다. |
| iOS | macOS에서 `.urivf/tauri/ios-<아키텍처>/`에 시뮬레이터 앱 또는 기기용 서명 IPA를 생성합니다. 선택한 시뮬레이터를 필요한 경우 부팅한 뒤 앱을 설치하고 실행합니다. | 앱을 빌드하고 설치합니다. |

- **Web.** `web` 바로가기 명령과 옵션은 [Web 미리보기](#web-미리보기)를 참고하세요.
- **Windows.** Visual Studio C++ x64 빌드 도구, Windows SDK, Rust MSVC 타깃과 WebView2를 준비합니다. [Tauri 준비](../../Urivf/sdk/tooling/cli/README.ko.md#tauri-빌드와-실행)
- **Linux와 WSL.** Windows에 Linux 배포판이 설치되어 있으면 메뉴에 `linux (WSL)`이 표시됩니다. 프런트엔드는 Windows에서 빌드하고, 기본 WSL 배포판에서 앱을 패키징하고 실행합니다. `--target linux --list`로 배포판 목록을 보고 `--wsl-distro Ubuntu`로 선택할 수 있습니다. 배포판에 Linux용 Node.js 26 이상, npm, Rust, C/C++ 빌드 도구, GTK 3·WebKitGTK 4.1 개발 패키지와 Debian 패키징 도구를 준비하세요. 창을 열려면 WSLg 또는 다른 Linux 디스플레이가 필요합니다. Windows 드라이브의 같은 앱을 다시 배포할 때는 열려 있는 GTK 창을 먼저 닫으세요. Linux 컴퓨터에서는 같은 `--target linux` 명령으로 직접 빌드하고 실행합니다.
- **macOS.** Apple Silicon에서는 `arm64`, Intel Mac에서는 `x64`를 기본으로 사용합니다. `--architecture`로 아키텍처를 지정할 수 있으며, 해당 Rust 타깃(`aarch64-apple-darwin` 또는 `x86_64-apple-darwin`)이 필요합니다.
- **Android.** 패키징에 `JAVA_HOME`, `ANDROID_HOME`, `NDK_HOME`을 설정합니다. 목록 조회에는 `ANDROID_HOME` 또는 `ANDROID_SDK_ROOT`를 사용하고, 둘 다 비어 있으면 `PATH`에서 `adb`를 찾습니다. 기기 ABI를 읽어 `arm64` 또는 `x64`를 고릅니다. `--destination device`나 `--destination emulator`로 목록을 좁힐 수 있습니다. [Android 준비](../../Urivf/sdk/tooling/cli/README.ko.md#tauri-빌드와-실행)
- **iOS.** Xcode와 해당 Rust 타깃을 준비합니다. 시뮬레이터에는 iOS 런타임이 필요합니다. 실기기에는 `rustup target add aarch64-apple-ios`로 Rust 타깃을 추가하고 아이폰의 개발자 모드를 켭니다. `--destination simulator`나 `--destination device`로 목록을 좁힐 수 있습니다. 실기기에는 `arm64`를 사용하고 시뮬레이터는 Mac CPU에 따라 `arm64-sim` 또는 `x64-sim`을 선택합니다. [Tauri 준비](../../Urivf/sdk/tooling/cli/README.ko.md#tauri-빌드와-실행) · [Apple 개발자 모드](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)

## 렌더 프로필

샘플의 `urivf.renderProfiles`에 프로필이 둘 이상 있으면 모든 플랫폼에서 샘플 앱을 고른 뒤 **Render profiles** 메뉴가 나타납니다. `--profile`에 `ganesh-webgl2`, `palettev-webgpu`, `palettev-webgl2`, `graphite-webgpu` 중 하나를 지정하면 메뉴를 건너뜁니다. 목록의 첫 항목이 앱 기본값이며 Enter만 누르면 이 값을 씁니다. 프로필이 하나뿐인 샘플과 `--profile` 없이 비대화형 터미널에서 실행할 때는 앱 기본값을 씁니다. `--list`는 샘플별 프로필을 보여 줍니다. 샘플은 네 프로필을 모두 선언합니다. `graphite-webgpu`의 Skia는 npm 패키지에 빌드되어 있어 샘플 빌드가 Skia를 컴파일하지 않습니다. [필요한 도구](../../Urivf/engine/graphite-web/README.ko.md#빌드와-테스트)

- **Web.** 헬퍼는 미리보기를 `?profile=<id>` URL로 열고 그 URL을 출력합니다. URL에 `profile`이 없으면 페이지는 앱 기본값을 씁니다. Build only는 게시본이 프로필과 무관하므로 프로필을 받지 않습니다.
- **Tauri.** 빌드는 앱의 모든 창을 `index.html?profile=<id>`로 열고 패키지의 `package.json`에 프로필을 기록합니다. `urivf run`은 다른 프로필로 빌드한 패키지를 거부하므로 프로필을 바꾸면 네이티브 패키지를 다시 빌드합니다. Windows에서 Linux를 배포할 때는 WSL 안의 빌드에 프로필을 넘깁니다.

```powershell
npm run deploy "--" --target windows --app Cupertino2 --profile palettev-webgpu
npm run deploy "--" --target android --app Testbed3 --mode debug --profile palettev-webgl2
npm run deploy "--" --target web --app Testbed3 --mode release --profile graphite-webgpu
```

[렌더 프로필](../../Urivf/sdk/tooling/cli/README.ko.md#웹-렌더링과-출처-간-격리)

## Web 미리보기

`web`을 넘기면 Web 메뉴에서 **Run on localhost**, **Cloudflare Quick Tunnel**, **ngrok tunnel**, **Build only**를 고를 수 있습니다. 로컬호스트에서 실행하거나 빌드만 할 때는 샘플 앱과 빌드 모드를 메뉴에서 고르거나 `--app`과 `--mode`로 지정합니다. 로컬호스트 실행은 게시한 빌드를 `127.0.0.1`에서 제공하고 기본 브라우저를 엽니다. `--no-launch`를 지정하면 URL을 출력하고 서버를 계속 실행하므로 브라우저에서 직접 열 수 있습니다. Ctrl+C를 누르면 로컬 서버와 헬퍼가 함께 종료됩니다.

```powershell
npm run deploy "--" web
npm run deploy "--" web --app Testbed3 --mode release
npm run deploy "--" web --app Testbed3 --mode debug --port 4173 --base /demo/ --no-launch
npm run deploy "--" web --app Testbed3 --mode release --build-only
npm run deploy "--" web --app Testbed3 --mode release --profile palettev-webgpu
```

**Build only** (`--build-only`)는 앱의 `.urivf/web/`(Release) 또는 `.urivf/web-debug/`(Debug)에 게시본을 생성하고 종료합니다. 로컬 미리보기의 기본 포트 `0`은 사용 가능한 포트를 자동으로 배정합니다. 기본 경로는 `/`입니다. `web --list`로 샘플 앱과 실행 방식을 보고, 앱을 선택해 `web --dry-run`으로 실행 계획을 확인합니다. `node helpers/deploy-helper/deploy.mjs`에도 `web`을 넘길 수 있습니다.

### 공개 HTTPS 터널

메뉴에서 **Cloudflare Quick Tunnel**을 고르거나 `--tunnel`을 넘깁니다. 터널 도구가 선택한 샘플의 Release 빌드를 `/`에 게시하고 공개 HTTPS 주소를 출력합니다. 헬퍼는 브라우저에서 그 주소를 엽니다. 주소만 출력하려면 `--no-launch`를 추가합니다. PowerShell 7과 Linux 컨테이너 모드의 Docker가 필요합니다. [터널 준비와 관리](tunnel/README.md)

```powershell
npm run deploy "--" web --app Testbed3 --tunnel
npm run deploy "--" web --app Testbed3 --tunnel --profile palettev-webgl2
```

Quick Tunnel 주소가 응답하지 않으면 메뉴에서 **ngrok tunnel**을 고르거나 `--ngrok`을 넘깁니다. 같은 빌드를 제공하며 ngrok 계정의 authtoken이 필요합니다. 처음 한 번 `tunnel/.env.example`을 `tunnel/.env`로 복사하고 `NGROK_AUTHTOKEN=` 뒤에 [authtoken](https://dashboard.ngrok.com/get-started/your-authtoken)을 적습니다. `.env`는 Git이 무시합니다. 무료 계정은 브라우저의 첫 방문에 ngrok 경고 페이지를 보여 줍니다. **Visit Site**를 누르면 앱이 열립니다.

```powershell
Copy-Item helpers/deploy-helper/tunnel/.env.example helpers/deploy-helper/tunnel/.env
npm run deploy "--" web --app Testbed3 --ngrok
```

터널이 실행되는 동안 헬퍼가 터미널에서 대기합니다. 같은 터미널에서 Ctrl+C를 누르면 컨테이너, 네트워크, 주소 파일을 정리하고 종료합니다. 터널이 열려 있는 동안 주소를 아는 사람이 샘플에 접속할 수 있습니다. `--port`는 `127.0.0.1`에 바인딩하는 Nginx 포트를 지정합니다.

## iOS 실기기 서명

아이폰을 선택하면 Mac 키체인에서 사용할 수 있는 개발 서명 팀을 찾습니다. 팀이 여러 개면 이름과 Team ID를 보고 선택합니다. 한 팀만 있으면 자동으로 선택합니다. `--development-team`, `APPLE_DEVELOPMENT_TEAM`, 앱의 `ios/tauri.conf.json`에 설정한 `bundle.iOS.developmentTeam`을 이 순서로 우선 사용합니다. [Tauri iOS 서명 설정](https://v2.tauri.app/distribute/sign/ios/)

```sh
npm run deploy -- --target ios --app Testbed3 --destination device --development-team ABCDE12345
```
