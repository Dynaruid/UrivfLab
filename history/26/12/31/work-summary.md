# WGSL 단일 원본과 빌드 전 자동 컴파일

원문 `work.md` · 2026-12-31 작성·완료 (KST) · 검토 기준 `b6c61cf` · 원문 조회 `git show 2d0eb5b:work.md`

개발자가 관리하는 효과 자산을 소유 패키지나 앱의 `assets/shaders` 아래 `.wgsl`과 `.effect.json`으로 통일했다. **w1~w5를 마쳤으며 직접 작성한 SkSL과 수동 셰이더 빌드 단계는 각각 0개다.** 빌드는 대상별 WGSL·SkSL·GLSL과 바인딩을 생성한다. WebGPU 파이프라인 생성, WebGL2 링크, Skia 효과 컴파일은 기기에서 실행한다.

## 구현

| 단계 | 결과 |
| --- | --- |
| w1 컴파일러 | Naga가 검증한 WGSL에서 SkSL을 생성하는 빌드용 WASM을 추가했다. 대상별 정의에서 좌표, 자식 셰이더 순서, WGSL·GLSL·SkSL의 파라미터 배치를 계산한다. 기존 schema 1의 WebGL2 변환도 지원한다. |
| w2 빌드와 배포 | SDK·개별 패키지·앱 빌드와 개발 서버, `urivf types`에 공통 생성기를 연결했다. 설치형 `@urivf/cli`에 JS와 WASM 컴파일러를 공급한다. 원본·정의·공통 함수·컴파일러 입력을 추적해 변경된 모듈을 생성하고 삭제된 정의의 출력물을 정리한다. |
| w3 Core와 렌더러 | `RuntimeShader`와 `ImageFilter.shader`가 생성된 효과 하나에서 렌더러별 입력을 읽는다. Core의 경계·가변 블러와 배경 합성, Graphite 그림자를 이관했다. Skia와 당시 femtovg의 가변 블러·리샘플링은 각자의 연산에 맞는 WGSL 진입점을 사용한다. |
| w4 Material·샘플·테스트 | Flutter 변환기가 InkSparkle WGSL과 정의를 만들고, 기존 float 28개의 순서를 검증한다. Shallow Water, Testbed 3와 테스트 효과도 이관했다. WebGL2용 GLSL 축약을 앱에서 컴파일러로 옮겼다. |
| w5 정리 | `.sksl` 모듈 선언과 임베딩 도구를 제거하고 생성 모듈을 Git 추적에서 뺐다. 패키지 공급 검사에 원본 소유권, 모듈 일치, 자산 ID 중복 검사를 추가했다. |

[WGSL 도구 문서](../../../../tools/Urivf.Wgsl/README.md)

## 당시 검증

- Windows 11 Chromium에서 `ganesh-webgl2`, `graphite-webgpu`, `femtovg-webgpu`, `femtovg-webgl2`로 확인했다. Shallow Water 화면과 Testbed 3 Scene Effects 미리보기는 네 프로필 모두 전환 전과 픽셀이 같았다. 경계 블러 12프레임과 가변 블러 5종 60프레임도 일치했다. 회전 효과는 Skia 두 프로필에서 비교했고 Ganesh 두 프레임의 한 픽셀만 한 단계 달랐다.
- InkSparkle은 Ganesh·Graphite에서 같은 렌더러의 기존 SkSL 결과와 일치했고 femtovg 두 프로필에서도 그려졌다. 파동의 채널 차이는 Ganesh 대비 최대 한 단계였다. 반짝임 위치는 프로필마다 달라 밝기 총량도 비교했다.
- SDK와 세 샘플의 Web 빌드, Node 테스트 512개, 린트·형식·WGSL 도구 타입 검사와 Chromium 렌더러 검사를 통과했다. w2에서 저장소 밖의 설치형 CLI로 Cargo 없이 Shallow Water의 Windows 프런트엔드를 빌드했다. 같은 입력의 재빌드는 컴파일과 쓰기 모두 0회였고 `sand.wgsl`만 수정하면 효과 1개를 다시 만들었다.
- 같은 프레임을 다시 그릴 때 새 셰이더·파이프라인 생성과 CPU 픽셀 읽기는 각각 0회였다. JS 번들은 Shallow Water에서 8,819바이트 줄고 Testbed 3에서 9,883바이트 늘었다. Testbed 3의 증가는 InkSparkle용 WGSL과 바인딩이 추가된 결과다.

## 검증 한계

- Windows WebView2 앱 창, Android, iOS·macOS·Linux는 미실행이다. 첫 표시 시간과 프레임 시간, `half`를 16비트로 계산하는 휴대폰 GPU의 화면과 성능은 미측정이다.
- Shallow Water는 개발 모드의 스크롤 시맨틱스 검사에서 화면이 멈췄다. w2의 개발 서버 갱신·오류 복구는 테스트 브라우저에서 해당 검사만 건너뛰어 확인했다. 릴리스 빌드는 정상 동작했다.
