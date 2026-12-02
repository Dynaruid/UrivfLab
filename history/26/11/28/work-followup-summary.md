# Doroti 대비 Urivf 후속 작업

원문 `work.md` · 작성 2026-11-28 KST · 최종 갱신 2026-12-01 KST · 원문 조회 `git show 5ddb8e3c:work.md`

**부분 완료.** 11월 29일의 첫 구현 기록에 이어 macOS 창·메뉴·Finder 드롭, iPhone 12 편집, Chrome·Windows 그래픽 합성, Android x64 에뮬레이터 입력을 확인했다. 아래 번호는 원문의 우선순위와 항목을 따른다. [선행 구현과 빌드별 검증](work-summary.md)

## P0 · 접근성과 데스크톱

| 작업 | 12월 1일까지 확인한 내용과 남은 조건 |
| --- | --- |
| 01 TalkBack | Android Testbed 3의 `Window draft`에서 이름·값 발화 확인이 남았다. IME 조합 중 스크롤·키보드 인셋이 바뀌어도 포커스, 시맨틱스 위치, 캐럿·선택이 같은 편집 세션을 가리켜야 한다. |
| 02 파일 드롭 | macOS Retina 2×에서 Finder 드롭 좌표와 파일 바이트, AppKit의 URI·일반 텍스트 송신을 확인했다. 읽기가 대기 중인 창을 닫고 같은 이름으로 다시 열었을 때 같은 토큰이 발급돼도 이전 읽기는 거절되고 새 파일만 읽혔다. Linux 설치 앱에서 같은 창 닫기·재열기 확인이 남았다. |
| 03 창·메뉴 | macOS AppKit 시트의 부모 입력 차단·복귀, 닫기 취소, 두 창의 한글 IME, 메뉴 클릭·가속키 각 1회, 부모 종료 시 자식·프로세스 종료를 확인했다. 시트 연결 실패 후 편집·메뉴 복구와 시트 재시도도 확인했다. macOS Liquid Glass와 Linux 창 외형은 후속 검토 대상으로 남겼다. |

## P1 · 그래픽과 SDK

| 작업 | 12월 1일까지 확인한 내용과 남은 조건 |
| --- | --- |
| 04 GPU 효과 | 중첩 불투명도 레이어에서 앞서 그린 배경을 읽고, WGSL에서 변환한 GLSL을 WebGL2 배경 필터로 실행했다. Chrome `beb07ec550b5`와 Windows WebView2 `414ba9d8f338`의 세 렌더 모드에서 픽셀·uniform 변경·컨텍스트 복구를 확인했다. 비사각형 클립·복합 변환 경계, 격리된 표면의 GLSL 공유, 캡처 면적·GPU 메모리·CPU 제출 비용은 미검증이다. |
| 05 PlatformView | Windows·Apple의 편집기와 전경, DOM·iframe의 라이브 블러, Android x64의 입력·복귀를 확인했다. 이동 중 정렬, 별도 OS 표면의 합성, ARM64 장치별 검증이 남았다. 플랫폼별 범위는 아래에 기록했다. |
| 06 외부 텍스처 | 디코더에서 업로드·GPU 완료·실제 표시까지 단계별 손실과 반복 Stop·재생성·뷰 종료 후 자원 회수를 계측해야 한다. Android AHB·Surface 및 Windows D3D11 제로카피는 공유 형식·동기화·반환 계약을 확인한 뒤 RGBA 경로와 비교하는 단계다. |
| 07 OS 언어 | Demo `f233d8502209`에서 macOS의 한국어 복귀와 iPhone 12의 실행 인자로 지정한 언어 우선순위를 확인했다. iPhone은 아랍어 RTL → 명시적 한국어 → 시스템 아랍어로 전환됐다. Windows·Apple의 실제 OS 언어 변경, Linux 실행 중 전환, 열린 대화상자·편집기의 상태 유지는 추가 확인 대상이다. |
| 08 초안 복원 | Android ARM64 실기기의 홈 이동·복귀와 백그라운드 프로세스 종료 후 새 실행에서 생명주기 이벤트, 선택 화면과 편집 초안 복원을 확인해야 한다. |
| 09 네이티브 플러그인 | 독립 패키지의 RID·ABI·네이티브 자산 검증과 CLI 공급이 남았다. 독립 스타터에서 호출·이벤트·구독 해제, 자산 누락·타깃·버전 불일치 및 창 권한 오류를 확인하는 것이 수락 기준이다. |

### 05의 플랫폼별 검증 범위

- **Windows·Chrome**에서 세 렌더 모드로 iframe 라이브 블러를 확인했다. Windows x64 `a847b6f5330f`의 200% 화면에서 EDIT 경계의 인접 행 평균 녹색 채널 차이 최댓값은 블러를 켜면 69.5에서 1.5로 줄었다. 효과 밖 경계, HWND, 입력·스크롤바·Tab·모달 복귀를 확인했다. 스크롤·네 모서리 드래그·125%와 200% 모니터 사이 이동 중 같은 DXGI 프레임에서의 정렬, 장시간 GPU 메모리, 내장 WebView2 등 별도 OS 표면의 라이브 효과와 나머지 DOM·OS 겹침 순서는 남아 있다. [Windows 화면 검사](../../../../Urivf/eng/fixtures/testbed-win32-platform-views.mjs)
- **macOS·iOS**는 Xcode 27.2로 macOS 앱·DMG, iOS Simulator 앱, 실기기용 개발 서명 IPA를 빌드했다. macOS Retina 2×에서 편집기 위치·클릭·한글·탭·모달 복귀와 VoiceOver 자막을 확인했다. iPhone 12에서는 UIKit 편집기·Skia 전경, 한 번의 터치 처리, 키보드 표시와 한글 확정값 유지를 확인했다. Simulator는 빌드까지 확인했다. macOS 디스플레이 간 이동·배율 변경, iOS 키보드 인셋 변화량·VoiceOver 발화가 남았다. [Apple 실행 기록](../27/work9-summary.md#apple-실행-명령)
- **Android·Linux**에서 Android x64 에뮬레이터의 Debug APK `414ba9d8f338`로 EditText 터치·입력·키보드 인셋·틴트 전환과 모달·회전·백그라운드 복귀 후 입력값을 확인했다. Galaxy S25 ARM64의 편집 입력과 전경 전환에 따른 표시 지연, Linux ARM64 설치 DEB의 GTK 편집기·Skia 전경·입력은 미검증이다. [Android 검사](../../../../Urivf/eng/check-tauri-android-platform-views.mjs)

## P2 · 위젯과 렌더링

| 작업 | 검토 조건과 수락 기준 |
| --- | --- |
| 10 CustomCarousel | 무한 루프·항목 겹침·위치별 효과를 쓰는 앱 요구가 생기면 검토한다. 휠·드래그·프로그램 이동 후 스냅과 루프 경계의 항목 상태 유지가 기준이다. |
| 11 OS 텍스트 범위 | Windows Demo의 태국어·크메르어·아랍어·한글·ZWJ 및 결합 문자에서 UI Automation과 CanvasKit의 범위별 좌표를 대조하고, OS 선택이 DOM·EditContext·Core의 선택과 캐럿에 반영되는지 확인해야 한다. |
| 12 전체 장면 네이티브 렌더링 | 문단·이미지·Picture·레이어 필터를 재생할 Tauri 공급 후보가 생기면 같은 기기·장면의 CanvasKit WebGL2와 입력·시맨틱스·복구·초기 로드·GPU 메모리·표시 지연을 비교한다. |

원문의 공통 검증 기준은 공개 SDK와 일반 CLI로 Demo·Testbed 3·독립 스타터를 실행하고, Web/PWA와 설치 Tauri의 빌드 ID·렌더러·ABI를 대조하는 것이다. 에뮬레이터와 실기기, 기능·발화·표시 성능·서명은 각각 관측한 범위로 판정한다.
