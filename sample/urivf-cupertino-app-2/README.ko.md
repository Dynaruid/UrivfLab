# Urivf Cupertino App 2

[English](README.md) | **한국어**

`DorotiLab/samples/DorotiCupertinoApp2`를 바탕으로 만든 Urivf 샘플입니다. Web과 Tauri에서 같은 Cupertino 위젯으로 여섯 탭을 구성합니다.

- **Components**에서 카운터 버튼, 스위치, 슬라이더, 활동 표시기와 다이얼로그를 사용합니다.
- **Profile**은 탭을 옮겼다가 돌아와도 이름과 인사말을 유지합니다.
- **Variable Blur**는 60행 목록 위에 높이 180의 가변 블러를 적용합니다. 스크롤하면서 강도를 조절하고 Full quality, Adaptive, Fast adaptive, Fixed 1/4, Dual Kawase를 비교할 수 있습니다.
- **Fonts**는 SUITE Variable, Roboto, Galmuri11을 비교하고 연속 굵기 조절과 여러 줄 입력을 지원합니다. Urivf는 `web/index.html`의 jsDelivr 스타일시트에서 SUITE Variable을 불러옵니다. CDN에 연결할 수 없으면 번들된 Roboto를 기본 글꼴로 사용합니다. Galmuri11은 레퍼런스 WOFF2의 압축을 푼 TrueType 파일을 포함합니다.
- **Upload**는 선택하거나 놓은 파일을 최대 8개까지 미리 봅니다. 이미지 한 개당 10 MiB, UTF-8 또는 BOM이 있는 UTF-16 텍스트 한 개당 1 MiB를 허용합니다. 파일 드롭을 지원하는 데스크톱에서는 Upload 탭에 파일을 놓을 수 있습니다. 목록은 앱 세션 동안 유지됩니다.
- **Settings**에서 시스템·라이트·다크 테마를 선택하고 현재 실행 환경을 확인합니다. 런타임 정보로 호스트, 운영체제, 웹 엔진, 아키텍처, Urivf 백엔드를, 격리 정보로 교차 출처 격리, 보안 컨텍스트, `SharedArrayBuffer`를 표시합니다. 렌더링 정보로는 요청한 렌더러와 실제 렌더러, 요청한 모드와 실제 모드, 렌더러가 알려 주는 GPU, 워커 격리 상태, CanvasKit 메모리를 표시합니다. Renderer 메뉴에는 `package.json`의 `urivf.renderProfiles`로 빌드에 넣은 렌더 프로필이, Render mode 메뉴에는 `auto`, `direct`, `worker-shared`가 있습니다. 각 행은 현재 선택을 보여 주고, 누르면 메뉴가 열립니다. 다른 항목을 고르면 주소에 `?profile=`이나 `?renderMode=`를 붙여 앱을 다시 엽니다. 선택은 주소에만 있으므로 앱을 새로 열면 첫 프로필과 `auto`로 돌아갑니다. WebGPU가 없는 웹 엔진에서는 WebGPU 프로필을, Ganesh가 아닌 렌더러에서는 워커 모드를 고를 수 없습니다.

하단 탭바는 탭 사이에 간격을 둔 가로 스크롤 Row입니다. 폭이 충분하면 가운데에 모이고, 좁으면 밀어서 넘길 수 있으며 선택한 탭이 보이는 위치로 스크롤됩니다. [탭바 코드](src/scrollable-tab-bar.ts)

`package.json`의 `targets.web.expandableView`가 켜져 있어 iPhone의 Safari에서 목록을 밀면 툴바가 접히고 그 뒤로 화면이 이어집니다. `false`로 바꾸면 앱 코드를 고치지 않고 끌 수 있습니다. 주소에 `?scrollLab`을 붙이면 이 동작을 시험하는 Scroll Lab 탭이 생깁니다. 긴 목록, 입력창, 슬라이더와 함께 내비게이션 바 아래의 스크롤뷰, 짧은 목록, 시트, 메뉴, 다이얼로그를 열 수 있습니다. `&ruler=1`을 더하면 화면이 제자리에서 벗어나는지 재는 눈금이 보입니다. [설정 설명](../../Urivf/sdk/tooling/cli/README.ko.md#모바일-브라우저의-툴바-뒤까지-뷰-확장) · [시험 화면 코드](src/expandable-view-page.ts)

## 실행

[SDK 준비 절차](../../README.ko.md#testbed-3-실행)를 마친 뒤 저장소 루트에서 실행합니다.

```powershell
npm run deploy "--" --target web --app Cupertino2
npm run deploy "--" --target windows --app Cupertino2
```

SDK 공급과 설치가 끝나면 이 폴더에서 `npm run dev:web`로 개발 서버를 실행할 수 있습니다. Windows 개발 창은 `npm run dev "--" --target windows`로 실행합니다. [플랫폼별 명령](../../Urivf/sdk/tooling/cli/README.ko.md)

휴대폰에서 열 때는 `npm run dev:web "--" --host <컴퓨터의 네트워크 주소> --https`를 씁니다. `http://`로 열면 iPhone에서 심하게 느립니다. [휴대폰의 브라우저에서 열기](../../Urivf/sdk/tooling/cli/README.ko.md#휴대폰의-브라우저에서-열기)

## 라이선스

레퍼런스는 [Doroti BSD 라이선스](LICENSE.doroti)를 사용합니다. 번들된 [Roboto](assets/fonts/LICENSE.roboto.txt), [Galmuri](assets/fonts/LICENSE.Galmuri)와 CDN에서 불러오는 [SUITE](assets/fonts/LICENSE.SUITE)의 라이선스를 제공합니다. Cupertino 패키지가 아이콘 폰트와 고지를 공급합니다.

선택한 플랫폼은 `package.json#urivf.platforms`에서 확인합니다. SDK 설치와 최초 `prepare` 후 Android Studio에서 `android/`, Xcode에서 `ios/App.xcodeproj`를 열 수 있습니다.
