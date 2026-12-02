# Urivf Skia

[English](README.md) | **한국어**

브라우저와 Tauri WebView는 npm 패키지 `canvaskit-wasm@0.42.0`의 기본 WebGL2 빌드를 사용합니다. 프런트엔드 빌드는 설치된 JS와 Wasm의 해시를 매니페스트와 대조한 뒤 두 파일을 앱의 로컬 자산으로 포함합니다. [런타임 매니페스트](../engine/skia-web/native-manifest.json)

보안 컨텍스트와 교차 출처 격리가 켜져 있으면 로더가 공유 Wasm 메모리에 쓴 값을 복제한 뷰에서 읽어 봅니다. 통과하면 검증된 두 자산으로부터 공유 메모리를 선언하는 Wasm과 `TextDecoder`, `ImageData`에 필요한 범위만 복사하는 JS 바인딩을 만들고 각각의 SHA-256을 확인합니다. 메모리 할당은 각 CanvasKit 인스턴스가 소유합니다. 구형 매니페스트, 미지원 환경, 공유 힙 초기화 실패 시 원본 런타임을 사용합니다. 렌더러 진단의 `wasmMemory`는 실제 CanvasKit 할당에서 확인한 메모리 종류입니다.

`npm install`를 실행한 뒤 `npm run build:sdk`로 SDK를 빌드합니다. `npm run build:skia`는 Web 어댑터를 컴파일합니다.

네이티브 전경을 켠 Tauri 창은 Web frame wire v1의 투명 clear, 평행이동, 사각 클립, 사각형, 둥근 사각형과 선을 Skia로 그립니다. SDK가 고정된 아카이브 길이와 SHA-256을 확인한 뒤 Cargo 잠금 파일로 빌드합니다. Windows는 premultiplied BGRA 픽셀을 D3D11로 DirectComposition에 업로드하고, Android는 premultiplied RGBA 픽셀을 투명 `TextureView`에 게시합니다. Linux는 premultiplied BGRA 픽셀을 Cairo로 `GtkOverlay`에 그립니다. iOS와 macOS는 클립 범위의 premultiplied BGRA 픽셀을 Metal로 투명 `CAMetalLayer`의 drawable에 복사합니다. [공급 매니페스트](../sdk/tooling/cli/templates/tauri/skia-foreground/supply.json) · [Windows 독립 검사](eng/build-native-foreground.mjs)

저장소 루트에서 실행합니다.

```powershell
node Urivf/skia/eng/build-native-foreground.mjs test
```

재사용한 Skia와 React Native Skia 코드의 출처와 라이선스를 유지합니다. [제3자 고지](THIRD_PARTY_NOTICES.md) · [패키지](../engine/skia-web/README.md)
