# Doroti 대비 Nelyx 기능 보강 · 구현과 검증

원문 `work.md` · 작성 2026-11-28 KST · 구현·검증 기록 및 요약 2026-11-29 KST · 원문 조회 `git show 9d5a1d73:work.md`

초기 비교는 NelyxLab `8a015b53c3e284f6dd37e563ca8127d694d07074`와 DorotiLab `3a9e07cc3eb087f0c623c1d73651ba865c92cb8b`의 공개 API와 제품 호스트 연결을 기준으로 했다. 날짜 현지화, Windows Acrylic, 기본 PlatformView는 선행 작업에서 구현했다. 11월 29일에는 아래 구현과 빌드별 관측을 기록했다. [현지화](../26/work6-summary.md) · [Acrylic](../27/work8-summary.md) · [PlatformView](../27/work9-summary.md)

**부분 완료.** 검증 결과는 당시 공급본과 실행 범위에 해당한다. 이번 공급의 Galaxy S25·Linux ARM64 실기기와 Apple Xcode·VoiceOver 결과는 미검증이다. Testbed 3 `abe2fa2239ba`의 `arm64-v8a` 서명 디버그 APK는 빌드했다. [12월 1일까지의 후속 결과와 남은 수락 기준](work-followup-summary.md)

## 반영한 구현과 확인 범위

| 작업 | 구현과 당시 확인 결과 |
| --- | --- |
| 01 접근성 | 유지된 시맨틱스 투영과 액션에 위치 패치를 연결하고 DOM에서 뷰 소유자와 기준 순번을 확인한다. 브랜치 이동 시 bounds·읽기 순서·액션의 전체 투영 일치와 미게시 프레임 폐기 후 전체 재투영을 검사했다. WebView2에서는 Core의 Tab 처리 결과를 활성 DOM 컨트롤에 반영한다. |
| 02 OS 드롭 | `OsDropTarget`을 Web·Windows WebView2 DataTransfer와 Linux·macOS Tauri 파일 수신에 연결했다. Chrome·Windows·Linux에서 `OsDragSource`의 외부 텍스트·URI 전달을 확인했다. Rust에서 창 종료와 동일 토큰 재발급 뒤 이미 시작한 읽기의 결과를 거절했고 SDK에서는 뷰 폐기 중 읽기 취소를 확인했다. |
| 03 창·메뉴 | 선언된 창의 런타임 생성·소유·닫기와 네이티브 메뉴를 연결했다. Windows·Linux x64에서 닫기 취소, 모달의 부모 입력 차단·복귀, 메뉴 클릭·가속키 각 1회, 부모 종료 뒤 자식 정리를 확인했다. Windows 두 창에서 한글 IME로 각각 `한글`과 `나무`를 확정하고 기본 창 초안을 유지했다. Web Demo `0764e852bc81`에서는 허용된 팝업과 팝업 차단 시 인앱 대화상자를 각각 열고 닫았다. |
| 04 GPU 효과 | CanvasKit SkSL 자식 색상 필터, 경계 지정 Gaussian, 가변 배경 블러와 worker 전달을 연결했다. Chrome·Windows WebView2의 세 모드에서 픽셀과 컨텍스트 복구 후 재표시를 확인했다. WGSL 도구의 WebGL2 GLSL ES 3.00 변환과 sampler·uniform 바인딩은 Chrome의 독립 2×2 픽셀 검사까지 완료했다. [효과 검사](../../../../Nelyx/eng/check-work-web.mjs) · [WGSL 컴파일러](../../../../tools/Nelyx.Wgsl/README.md) |
| 05 PlatformView | Windows EDIT·세로 스크롤바·Skia 전경을 한 DirectComposition 대상에 커밋했다. 클릭·캐럿·스크롤바·Tab·접근성과 두 번째 컨트롤을 숨긴 뒤 동일 EDIT HWND·편집값을 확인했다. Testbed 3 `d6548e378b70`의 세 렌더 모드에서 EDIT와 내장 WebView2의 겹침 순서를 바꿔 픽셀·클릭 대상·편집값을 확인했다. WebView2에서 HTML 편집, 앱 자산의 앞뒤 탐색, 초기 디렉터리 밖 요청 거절을 확인했다. |
| 06 텍스처 | `TextureRegistry`·`Texture`에 RGBA·Canvas·VideoFrame을 연결해 Web에서 pause·seek·freeze·resize·recreate·stop을 확인했다. Chrome·Windows WebView2의 세 모드에서 컨텍스트 복구 후 동결 픽셀 유지와 재생을 확인했다. 실제 1280×720/30 카메라를 320×180 RGBA로 공급하고 Stop 뒤 트랙 종료와 장면 제거를 확인했다. 소비를 늦춘 Core 검사에서 최신 프레임과 크기 변경 프레임만 업로드했고 폐기까지 공급 프레임 8개와 이미지 2개를 모두 반환했다. |
| 07 현지화 | Vite 앱 ARB 생성기와 Demo의 한국어·영어·아랍어를 연결했다. 중첩 plural/select와 누락 키·잘못된 placeholder 진단을 검사했다. Chrome의 활성 편집과 조합 입력, Chrome·Windows의 RTL과 날짜 대화상자, Windows의 우선 UI 언어 조회를 확인했다. GLib·Android Configuration·Apple Foundation의 우선 언어를 Tauri에 연결했다. |
| 08 복원 | 생명주기 리스너·IndexedDB·Tauri 원자적 체크포인트와 창별 초안을 연결했다. Web 새로고침과 Windows·Android x64 새 프로세스에서 선택 화면·초안을 복원했다. Windows는 두 창 동시 쓰기 중 한 건만 승인했으며 손상된 체크포인트에서 초기 상태로 복구했다. |
| 09 플러그인 | 타입 있는 호출·이벤트·구독 해제와 버전·타깃을 포트와 Rust 등록에 연결했다. 독립 스타터 Web·Windows에서 호출과 이벤트 값 `15`를 확인했다. 명령 권한이 없는 창은 `permission-denied`를 받고 이벤트 발행이 차단됐다. SDK 포트의 중복 등록·구독, 타깃·버전·메서드 오류 거절과 해제·폐기 뒤 전달 차단을 검사했다. |
| 10 Core 위젯 | AnimatedList·Grid와 Sliver 변형, OverlayPortal, 범용 UndoHistory를 추가했다. Web에서 리스트 삽입·삭제, Undo·Redo와 포털의 RTL 상속을 확인했다. Core에서 Grid·두 Sliver 변형의 삽입·삭제가 겹칠 때 선택 항목의 키·상태와 120px 스크롤 오프셋을 유지했고 뷰 종료 뒤 컨트롤러와 티커를 해제했다. |
| 11 조판·편집 | CanvasKit에서 태국어·크메르어 단어 경계와 fallback, 아랍어 RTL, 한글 조합·ZWJ·결합 문자의 UTF-16 클러스터를 확인했다. Demo에 Noto 태국어·크메르어 글꼴과 OFL을 포함했다. EditContext 편집값과 선택을 접근성 DOM에 동기화했다. Windows Demo `4429ad5d6cba`의 UI Automation에서 다국어 편집값·전체 선택을 읽었고, DOM에서 지정한 ZWJ 선택은 EditContext와 UI Automation에 일치했다. UI Automation은 해당 선택의 화면 사각형도 반환했다. |
| 12 네이티브 렌더링 | PlatformView용 네이티브 Skia 전경 디코더의 재생 범위를 검토했다. 당시 Tauri 전체 장면 공급은 CanvasKit Ganesh/WebGL2였으며, 전체 장면의 문단·이미지·Picture·레이어 필터를 재생할 공급 후보는 검토 대기다. |

## 접근성 게시 계측

Demo direct의 같은 공급본에서 증분 투영·위치 패치를 켜고 끄며 비교했다. 합성 휠로 0–210px를 왕복하고 스크립트로 뷰포트 너비를 최대 36 CSS px 줄였다가 복귀했다. DOM 쓰기는 위치·크기 스타일 변경이며 게시 p95는 CPU 계측값이다.

| 호스트·동작 | 순회 노드 증분 / 전체 | DOM 쓰기 증분 / 전체 | 게시 p95 증분 / 전체 (ms) |
| --- | ---: | ---: | ---: |
| Chrome 스크롤 | 1,023 / 1,072 | 264 / 264 | 0.400 / 0.400 |
| Chrome 뷰포트 | 576 / 576 | 300 / 300 | 0.300 / 0.300 |
| WebView2 스크롤 | 1,024 / 1,024 | 264 / 264 | 0.325 / 0.340 |
| WebView2 뷰포트 | 588 / 588 | 300 / 300 | 0.315 / 0.360 |

- Windows x64 Demo `47c58c827ac7` direct에서 200% 배율의 오른쪽 아래 모서리를 96×60 물리 px 줄였다가 복귀했다. HWND와 WebView2에서 각각 13개 크기를 관측했고 편집 DOM 노드·포커스·선택 범위를 유지했다. 25개 뷰포트 세대에서 72회 게시, 순회 864개, 위치·크기 쓰기 480회, 게시 p95 0.245ms였다. Acrylic 왕복 전환도 확인했다. EditContext 적용본 `4429ad5d6cba`의 같은 범위에서는 25개 세대, 52회 게시, 순회 864개, 쓰기 480회, 게시 p95 0.240ms를 기록했다.
- Windows Testbed 3 `3af0d3be5e54`에서 Narrator의 `Window draft` 발화를 기본 창과 소유 모달에서 포착했다. Tab 뒤 각각 `Host services`와 모달 안 `Open scene texture`가 시스템 접근성 초점을 받았다. `abe2fa2239ba`에서도 편집기 발화, 모달 Tab과 두 창의 한글 IME를 확인했다. [시맨틱스 검사](../../../../Nelyx/eng/check-semantics-transport.mjs) · [Windows 패키지 검사](../../../../Nelyx/eng/check-tauri-windows.mjs)

## OS 드롭과 PlatformView의 Windows·Linux 관측

- Web에서 파일·텍스트·URI와 모달 차단을 확인했다. Windows Explorer에서 파일 바이트 `01 02 ff`, Escape 취소와 기존 파일 선택을 확인했다. Testbed 3 `d6548e378b70`은 드래그 중 도구 창을 125%에서 200% 모니터로 옮길 때 두 배율에서 신뢰된 `dragover`가 발생했고 새 배율에서 `03 05 07`이 도구 창에만 전달됐다. 후속 `abe2fa2239ba`에서도 배율 변경을 확인했다.
- Linux x64 X11에서는 GTK Xdnd 파일 수신을 확인했다. Linux 외부 GTK 창의 텍스트와 URI 수신은 각각 독립 실행에서 확인했고, 기준 WebKitGTK 샘플은 드롭 뒤 소스 초점을 돌려 다음 드래그도 처리했다. Windows의 외부 수신 앱은 WinForms를 사용했다.
- Windows x64 Testbed 3 `dd9e3d739c05` direct에서 60Hz 가상 입력으로 각 모서리를 가로 ±98px, 세로 약 ±59px 움직였다. 같은 DXGI 프레임에서 EDIT·Skia 버튼·CanvasKit 슬롯의 상대 위치를 비교했다. 두 모니터 사이를 옮긴 뒤 정지 오차는 0px였다. 내장 WebView2의 이동 중 슬롯 동기화는 후속 확인 항목이다. [W9의 이전 관측과 기기별 재개 조건](../27/work9-summary.md#재개-지점)

| 배율·네 모서리 | 비교 / 이동 프레임 범위 | EDIT–Skia 버튼 p95 / 최대 | EDIT–CanvasKit 슬롯 오른쪽 p95 범위 / 최대 |
| --- | ---: | ---: | ---: |
| 200% | 214–236 / 224–238 | 0 / 0px | 1–13 / 16px |
| 125% | 202–228 / 215–235 | 1 / 1px | 1–14 / 15px |

## GPU 효과와 텍스처 계측

- Testbed 3 Web `98134fede68d`의 Chrome direct는 Radeon 780M D3D11 경로를 선택했다. 효과의 가시 영역은 각각 280×112px였다. 최대 sigma 10인 배경 필터는 여유 25px를 적용한 뒤 표면 경계에서 잘려 329×162px를 샘플링했다. 12회 uniform 전환을 포함한 관측에서 GPU 완료 98프레임, CPU 제출 p95 19.0ms, GPU 프로세스 커밋 메모리 96.26→101.84MiB를 기록했다.
- Web `f79fc729b054` Chrome direct에서 uniform을 6번 왕복 전환한 뒤 자식 표면 92개·자식 스냅샷 92개·배경 스냅샷 91개가 모두 해제됐다. SkSL은 효과별로 한 번 컴파일됐고, 컨텍스트 교체 시 두 이전 프로그램을 해제하고 각각 다시 컴파일했다. Ganesh 전체 컨텍스트 캐시는 진입 전 9,002,112B, 전환 뒤 17,646,420B, 복구 뒤 9,342,844B였다.
- Web `98134fede68d` 동영상 장면의 2.713초 동안 TextureSource 업로드 74개·공급 큐 폐기 0개, 장면 GPU 완료 103개·렌더러 폐기 0개, CPU 제출 p95 5.3ms를 관측했다. RGBA 한 프레임은 320×180에서 230,400B, 640×360에서 921,600B였다. GPU 프로세스 전체 커밋 메모리는 재생 전 129.45MiB, 기본 크기 131.30MiB, 확대 145.64MiB, Stop 350ms 뒤 151.66MiB였다. 디코더·표시 프레임 손실과 Stop 뒤 자원별 회수는 후속 계측 범위다. [브라우저 장면 검사](../../../../Nelyx/eng/check-work-web.mjs)

## Linux 로케일과 Android x64 에뮬레이터

- Linux x64 설치 패키지를 `LANGUAGE=ar:ko_KR`에서 실행해 `System`의 아랍어, 명시적 한국어 선택, 영어 날짜 대화상자를 확인했다. Android x64 Testbed에서 재시작 후 앱별 언어 목록 순서를 확인했다. Demo `5c6ba293f2bd`에서는 실행 중 앱별 언어를 영어·한국어·아랍어로 바꿨고 같은 편집 요소의 초안·선택 및 열린 날짜 대화상자의 아랍어 RTL을 확인했다. [Demo 현지화 검사](../../../../sample/nelyx-demo-app/eng/check-localization.mjs)
- Testbed 3 `abe2fa2239ba`에서 실제 EditText 터치·IME 인셋·모달·복귀와 생명주기 이벤트를 확인했다. 프로세스 재시작 뒤 선택 화면·초안을 복원했다. TalkBack의 가상 키보드 탐색에서 `Nelyx Material 3`, `Select an image color`, `Open scene texture`의 발화 표시와 `Window draft` 편집 필드의 접근성 초점 이벤트를 관측했다. 편집 필드의 발화 및 조합 중 좌표·선택은 후속 확인 범위다. [Android 호스트 검사](../../../../Nelyx/eng/check-tauri-android-platform-views.mjs)
