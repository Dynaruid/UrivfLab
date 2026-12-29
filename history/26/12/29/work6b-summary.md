# Graphite 글리프 아틀라스 유지와 Skia 로컬 빌드 재사용

원문 `work6b.md` · 2026-12-29 작성·구현 (KST) · **w6.2·w6.5 채택, 프레임 목표 미달, w6.6 CI 배포 철회** · 검토 기준 `c5ffa11` / 구현 `132d891` / 배포 제거 `befb0d9` · 원문 조회 `git show b6185be:work6b.md`

## 결과

[도입한 Graphite](../28/work5-summary.md)에서 글리프를 매 프레임 다시 올리는 비용을 없앴다. PC의 Cupertino 2 홈 스크롤에서 **메인 스레드 시간은 4.85 → 3.91 ms/장**으로 줄었다. 같은 실행의 Ganesh는 2.90~2.92 ms였다. 원문의 판정은 약 +34%로 목표 +20%를 넘었다. 그린 프레임 비율도 97.7%로 Ganesh 99.8%보다 2.1%p 낮아 목표 1%p에 미달했다.

Skia는 이 기기에서 컴파일한 아카이브를 다시 쓴다. 프로젝트 정리 후 Graphite 패키지 빌드는 **3분 7초**, 그중 Graphite 모듈은 47초였다. 소스에서 빌드할 때는 같은 기기에서 641~700초가 걸렸다.

## w6.1~w6.3 측정과 선택

Windows Chromium, 하드웨어 GPU, 1280×800, DPR 2, 165 Hz에서 함수 이름을 보존한 모듈을 번갈아 8회 측정했다. [Graphite 옵션](../../../../Urivf/engine/graphite-web/rust/gpu.rs)에서 `fRequireOrderedRecordings`를 켜 순서대로 재생되는 프레임 사이에 글리프 아틀라스를 유지했다.

| 홈 스크롤 | 전 | 후 |
| --- | ---: | ---: |
| JavaScript / Wasm, ms/장 | 2.46 / 1.50 | 1.96 / 1.08 |
| 그린 프레임 / rAF | 97.1% | 97.7% |
| R8 업로드, B/장 | 113,376 | 0 |
| `copyBufferToTexture` / `mapAsync`, 회/장 | 3 / 4 | 0 / 2 |
| `createBindGroup` / 패스, 회/장 | 56 / 16 | 55 / 16 |

- Galaxy S25의 Chrome 159, 60 Hz에서는 Graphite 7.77 → 7.86 ms, Ganesh 7.81~7.93 ms로 차이가 뚜렷하지 않았다. PC에서 그리지 못한 rAF가 CPU와 GPU 중 어디서 발생했는지는 분리하지 못했다.
- 아틀라스 검사에서 790프레임 중 일곱 지점을 새 표면과 비교했다. 마지막 지점의 글자 가장자리에서만 321개 값이 1씩 달랐다. 두 엔진의 표면 검사, Ganesh 화면 비교와 백엔드 검사를 통과했다.
- `fUseDrawListLayer`와 MSAA 옵션 둘은 호출 수와 화질을 보고 제외했다. 옵션별 프레임 시간은 재지 않았다. Wasm SIMD는 모듈이 약 165 KB 커졌고 PC에서 5% 넘게 줄어든 장면이 없었다. Galaxy의 Wasm 시간은 4~8% 늘어 되돌렸다.

## w6.4 남은 비용

### 바인드 그룹 생성 비용

Skia의 `DawnCommandBuffer::syncUniformBuffers`는 immediates를 쓸 때만 캐시된 바인드 그룹을 썼다. wgpu 31의 WebGPU 경로에서는 유니폼 바인딩이 바뀔 때마다 새로 만들었다. 홈에서 프레임당 55회였고 Testbed 3에서 약 0.13 ms가 들었다. 남은 `mapAsync` 두 번도 Skia 내부 업로드에서 발생했다.

Ganesh를 빼고 빌드한 Skia는 그림자 테셀레이션을 캐시하지 않았다. 외곽선만 보관해도 비용이 남아 실험을 되돌렸다. **w6.4에서 채택한 코드 변경은 없다.** 화면 크기의 `saveLayer`를 만드는 홈 위젯은 찾지 못했다. rust-skia·Skia에 보낼 제안은 초안만 작성했다.

## 바이너리 배포처

당시 필요했던 것은 `wasm32-unknown-unknown`, WASI SDK 33, rust-skia 0.159.0, wgpu 31에 링크할 정적 라이브러리였다. 조사한 rust-skia·JetBrains·Shopify 등의 Wasm 배포물은 Emscripten용이거나 구성이 달랐다. CanvasKit은 이미 링크된 Ganesh·WebGL 모듈이었다. 이 조합에 맞는 배포처를 찾지 못했다.

### w6.5 로컬 아카이브

- [빌드 도구](../../../../Urivf/eng/skia-binaries.mjs)가 `%LOCALAPPDATA%\Urivf\skia-binaries`에 9.7 MB 아카이브와 라이선스 고지를 보관한다. 위치는 `URIVF_SKIA_BINARIES`로 지정한다. `cleanup`의 `Project`는 유지하고 `DeveloperCaches`·`All`은 삭제한다.
- 라이브러리·bindgen 버전과 체크섬, 기능·최적화 설정, WASI SDK·LLVM·libc 버전과 컴파일 환경을 지문에 반영한다. 일치하는 파일이 없으면 소스에서 빌드한다.
- `cleanup`과 `npm ci` 뒤 `npm run build --workspace @urivf/graphite-web`로 확인했다. 모듈과 고지는 정리 전과 바이트까지 같았다. 187초 중 83초가 WASI SDK를 다시 받는 시간이었다. 의존하는 워크스페이스 패키지도 먼저 빌드하게 했다.

### w6.6 CI 배포 철회

최초 워크플로 실행은 작업 시작 전에 실패했고 릴리스와 증명은 생성되지 않았다. 이후 워크플로, 고정 목록, 원격 바이너리 다운로드·검증 코드와 배포 절차를 제거했다. Skia 아카이브는 로컬 빌드만 쓴다.

Linux 컨테이너에서 만든 아카이브를 Windows에서 재사용한 검사는 SIMD 실험 구성에서만 진행했다. 고지는 같았지만 모듈은 128 B 달랐다. 최종 비SIMD Linux 빌드, Apple·Linux 데스크톱·Firefox·Safari, 시작·디코드·캡처 시간, 이 변경 뒤 Galaxy Testbed 3 화면과 Variable Blur 전후 비교는 미확인이다.
