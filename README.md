# Status (`status.kjhmatt.com`)

`menu.kjhmatt.com`, `aistudy.kjhmatt.com`(+`stream-tunnel`), `kingogpt.kjhmatt.com`(+`mkingogpt`) 3개 서비스 그룹(6개 엔드포인트) 통합 상태 페이지.

## 아키텍처
- **Cloudflare Workers + Static Assets (`./public`) + D1 + Cron Trigger (`* * * * *`)**
- 백엔드 Cron이 **1분마다** 6개 엔드포인트를 병렬 프로브하여 D1(`STATUS_DB`)에 저장하고, 7일(1주일)이 지난 데이터는 자동 정리합니다.
- `GET /api/status`는 **읽기 전용(Read-Only)** 으로 저장된 최신 상태와 7일치 56구간(3시간 고정 간격) 세로 바 집계만 반환합니다. 방문자가 수동 새로고침이나 심층 점검을 트리거할 수 없습니다.
- 순수 검정 배경(`#000000`) + `shadcn/ui` 다크 디자인 토큰 기반이며, 추후 관리자 로그인 및 Maintenance 페이지를 붙일 수 있도록 헤더 네비게이션(`#admin-nav-slot`)과 배너(`#maintenance-slot`) 공간이 예약되어 있습니다.

## 로컬 실행 및 테스트
```powershell
npx wrangler dev --port 8788 --test-scheduled
```
- 대시보드: `http://127.0.0.1:8788`
- 수동 Cron 트리거 테스트: `http://127.0.0.1:8788/__scheduled`

## Cloudflare 배포 절차
1. Cloudflare 대시보드(또는 CLI)에서 D1 데이터베이스 생성:
   ```powershell
   npx wrangler d1 create status-kjhmatt-db
   ```
2. 발급된 `database_id`를 `wrangler.toml`의 `[[d1_databases]]` 항목에 기입합니다.
3. Cloudflare Workers & Pages → **Create Worker** → GitHub(`kjhmatt/status-kjhmatt`) 연결 후 배포합니다 (`npx wrangler deploy` 자동 실행).
4. Worker Settings → Domains & Routes에서 `status.kjhmatt.com` 커스텀 도메인을 연결합니다.
