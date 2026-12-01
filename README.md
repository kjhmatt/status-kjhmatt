# status.kjhmatt.com

menu / aistudy(+stream-tunnel) / kingogpt(+mkingogpt) 통합 상태 대시보드.
Cloudflare Pages + Advanced Worker(`_worker.js`) 구조. 빌드 도구 없음, 추가 비용 없음.

- `GET /api/status` : 6개 엔드포인트 병렬 프로브 (15초 Edge 캐시)
  - `?refresh=1` 캐시 무시 / `?deep=1` 카카오 API 실제 호출 (쿼터 소모)
- 상태: operational / degraded / process_down(502) / host_offline(530) / outage
- KingoGPT 묶음은 노드 1개 이상 정상이면 그룹 정상(`1/2 Nodes Active`)
- 히스토리: 브라우저 localStorage (`status_kjhmatt_history_v1`, 최근 60회). KV 서버 히스토리는 미구현(선택 확장).

## 로컬 테스트
```
npx wrangler pages dev .
```
(`/api/status`는 Worker 필요. 단순 정적 서버로는 UI만 확인 가능)

## 배포
1. `git init && git add . && git commit -m "feat: status dashboard"` 후 GitHub에 push (예: `kjhmatt/status-kjhmatt`)
2. Cloudflare 대시보드 → Workers & Pages → Create → Pages → GitHub 연결, 빌드 명령 없음, 출력 디렉터리 `/`
3. Custom domains → `status.kjhmatt.com` 추가 (기존 CNAME 충돌 시 기존 레코드 삭제; menu 때와 동일 이슈)
4. 환경변수/시크릿 불필요

## 주의
- `_worker.js`가 있으면 `functions/` 디렉터리는 무시되므로 두지 않음.
- 5개 대상 도메인이 같은 Cloudflare 존이면 Worker→Worker fetch가 제한될 수 있음. `aistudy` 프로브가 오탐(`outage`)이면 해당 Worker에 라우팅/Service Binding 방식 검토 필요 (미검증).
