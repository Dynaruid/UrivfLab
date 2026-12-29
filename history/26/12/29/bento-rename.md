# 레이아웃 엔진 이름 변경

2026-12-29 KST

레이아웃 엔진 이름을 `Taffy`에서 **Bento**로 바꿨다. 같은 이름의 Rust 레이아웃 라이브러리 [DioxusLabs/taffy](https://github.com/DioxusLabs/taffy)와 혼동할 여지가 있어서다. 이 엔진은 저장소에서 직접 만든 것이며 해당 라이브러리에 의존하지 않는다. [엔진 문서](../../../../Urivf/engine/README.md#bento-layout)

## 변경 범위

- 엔진 소스는 `Urivf/engine/bento/`로 옮겼다. 크레이트는 `urivf-bento`, WASM export는 `bento_*`, 배포 파일은 `hosting/bento.wasm`이다.
- TypeScript 파일과 식별자, 바인딩 생성기, 테스트, 문서를 새 이름에 맞췄다. npm 스크립트는 `test:bento`다.
- 공개 경로는 `@urivf/core/hosting/bento*`로 바뀌었다. 이전 경로는 남기지 않았으므로 외부에서 쓰던 코드는 수정해야 한다.
- 바인딩 네임스페이스가 `urivf.bento`로 바뀌어 패킷 `VERSION`도 달라졌다. 호스트와 WASM은 같은 빌드의 것을 써야 한다.

이 날짜 이전의 이력에 나오는 Taffy는 지금의 Bento를 가리킨다. 본문은 당시 이름으로 두고, 옮긴 파일을 가리키는 링크 주소만 고쳤다.

## 검증

- SDK 빌드, `npm test`, `test:bento`, 린트, 포맷 검사, 바인딩 검사를 통과했다.
- `history/`를 뺀 추적 파일과 `Urivf/dist`의 파일 이름에 이전 이름이 남아 있지 않다.
- 샘플 앱의 빌드와 브라우저·Android 실행은 확인하지 않았다.
