# Urivf 웹 HTTPS Quick Tunnel

Urivf 샘플을 웹 Release로 빌드하고 Docker의 Nginx와 Cloudflare Quick Tunnel로 제공합니다. 다른 기기에서 출력된 HTTPS 주소를 열면 됩니다. Cloudflare 계정과 도메인 없이 사용할 수 있으며, 주소를 아는 사람은 누구나 접속할 수 있습니다. [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

## 시작과 종료

PowerShell 7, Linux 컨테이너 모드의 Docker, Urivf 웹 빌드 도구가 필요합니다. 저장소 루트에서 배포 헬퍼의 Web 메뉴에서 **Cloudflare Quick Tunnel**을 고르거나 `--tunnel`로 바로 실행합니다. [Urivf 웹 빌드 준비](../../../README.ko.md#testbed-3-실행)

```powershell
npm run deploy "--" web --app Testbed3 --tunnel
```

배포 헬퍼는 HTTPS 주소를 출력한 뒤 터널이 실행되는 동안 대기합니다. 같은 터미널에서 Ctrl+C를 누르면 터널 컨테이너, 네트워크, 주소 파일을 정리하고 종료합니다.

터널 도구는 선택한 앱을 기존 Urivf 빌드 명령으로 게시하고, `.urivf/web`을 읽기 전용으로 마운트합니다. 공개 HTTPS에서 빌드 ID, COOP/COEP 헤더, JS·워커·Wasm의 MIME 타입을 확인한 뒤 주소를 출력하고 이 폴더의 `generated-url.txt`에 저장합니다.

Nginx는 Release 빌드가 만든 `.gz` 파일을 보내고, 이름에 해시가 있는 `chunks/`는 브라우저가 다시 묻지 않도록 `immutable`로 보냅니다. `no-transform`을 함께 보내므로 Cloudflare가 대신 압축할 것으로 기대하지 않습니다.

## 독립 실행

`start`를 직접 실행하면 주소를 출력한 뒤 터널을 Docker에서 계속 실행합니다. 기본 앱은 `sample/urivf-testbed-app-3`입니다. 다른 샘플을 사용하거나 기존 빌드를 재사용할 수 있습니다. `-App`과 `-PublishRoot`의 상대 경로는 저장소 루트를 기준으로 해석합니다.

```powershell
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 start -App sample/urivf-testbed-app-3
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 start -SkipPublish -App sample/urivf-testbed-app-3
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 start -SkipPublish -PublishRoot 'C:/path/to/urivf/web'
```

한 번에 앱 하나를 공유합니다. `start`를 다시 실행하면 새 주소가 발급됩니다. `-SkipPublish`는 기존 Release 파일을 사용합니다. 로컬 주소는 `http://127.0.0.1:5090`입니다. 포트가 사용 중이면 시작 전에 `$env:URIVF_PREVIEW_PORT = '5091'`처럼 지정합니다.

Docker 전용 네트워크의 기본 서브넷은 `172.16.245.0/28`입니다. 기존 네트워크와 주소가 겹치면 `URIVF_PREVIEW_SUBNET`에 사용 가능한 서브넷을 지정합니다.

## 관리

```powershell
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 url
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 status
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 logs
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 stop
pwsh -NoProfile -File ./helpers/deploy-helper/cloudflared/tunnel.ps1 validate -App sample/urivf-testbed-app-3
```

`validate`는 게시된 웹 빌드와 필수 파일을 검사합니다. `-PublishRoot`로 별도 게시 폴더를 지정할 수 있습니다. `stop`은 `start`로 실행한 터널의 컨테이너, 전용 네트워크, 주소 파일을 정리합니다.
