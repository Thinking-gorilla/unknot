# unknot API·연동 명세서

| 항목 | 내용 |
|---|---|
| 버전 | v0.17 · 외부용 API 문서(Swagger UI) |
| 작성일 | 2026-12-09 |
| 기준 | [기능 명세서](FSD.md) · [기술 설계서](TECH-DESIGN.md) |
| 연결 | [화면 설계서](SCREEN-DESIGN.md) · [테스트·인수 기준서](TEST-ACCEPTANCE.md) |

> **우선순위(2026-12-10)**: M1 범위(인증, 포털, 공개 접수, 관리, 토큰·MCP)의 계약은 [API 명세](API명세/01_API명세.md)가 기준이다. 이 문서의 같은 경로 설명과 다르면 API 명세를 따른다. 알려진 차이: 오류의 `fields`는 배열(`[{ field, code }]`)이고, 필수 계정의 2단계 해제는 403 `ACTION_NOT_ALLOWED`, 초대 중복은 계정이 있거나 대기 중인 초대가 있는 이메일이며, 초대 토큰은 주소가 아니라 요청 본문으로 보낸다. 이 문서는 M2 이후 연동(GitHub, 메일, 배포, 모니터링)의 요약으로 쓰고, 각 단계에서 API 명세로 옮긴다.

## 1. 공통 계약

이 문서는 전체 범위의 계약 요약이다. 요청·응답 필드와 오류 코드는 [API 명세](API명세/01_API명세.md)에 단계별로 쓴다(지금은 M1 범위). 두 문서가 다르면 API 명세에 쓰인 범위에서는 API 명세를 따른다.

- 내부·포털 API는 `/api/v1` 아래에서 JSON을 주고받는다. 아래 경로는 이 접두사를 기준으로 적었다. 첨부 전송과 GitHub 웹훅은 각 전송 형식을 따른다.
- 계정이 필요한 API는 서버 세션에서 사용자와 접근 범위를 확인한다. 세션을 사용하는 변경 요청에는 요청 출처와 위조 방지 검증을 적용한다. 공개 양식은 활성 양식 범위와 요청 제한을 적용하고, GitHub 웹훅은 전용 서명으로 인증한다.
- 날짜와 시각은 ISO 8601 UTC, 실제 투입시간은 정수 분을 사용한다. 사람이 보는 티켓 번호와 API가 사용하는 리소스 ID를 구분한다.
- 목록은 권한 적용 후 커서 페이지네이션을 사용한다. 기본 정렬은 최근 갱신 내림차순이며, 같은 시각에는 ID를 보조 정렬 키로 쓴다. 응답에 `items`와 후속 요청용 `nextCursor`를 포함한다.
- 접수와 개발 이관에는 `Idempotency-Key`를 요구한다. 같은 요청 범위에서 같은 키와 같은 입력은 기존 결과를 반환한다. 같은 키에 다른 입력이 들어오면 충돌을 알린다. 티켓·작업의 상태성 변경은 `expectedVersion`을 비교하고, 불일치 시 새로고침할 수 있는 충돌 응답을 반환한다.

| HTTP | 코드 예시 | 의미 |
|---|---|---|
| 400 | `INVALID_REQUEST` | JSON 형식, 필수 헤더 또는 잘못된 요청 구조 |
| 401 | `AUTH_REQUIRED` | 로그인 또는 유효한 연동 인증이 필요함 |
| 403 | `ACTION_NOT_ALLOWED` | 리소스를 볼 수 있으나 해당 동작 권한은 없음 |
| 404 | `RESOURCE_NOT_FOUND` | 대상 조회 범위 밖이거나 대상이 없음 |
| 409 | `VERSION_CONFLICT`, `IDEMPOTENCY_CONFLICT` | 버전 불일치 또는 같은 요청 키에 다른 입력 |
| 422 | `VALIDATION_FAILED`, `TRANSITION_NOT_ALLOWED` | 필드값, 상태 전이, 업무 사전 조건의 검증 실패 |
| 429 | `RATE_LIMITED` | 공개 접수 또는 요청 제한에 도달 |

오류 본문은 `error.code`, 사용자에게 표시할 `error.message`, 선택적인 `error.fields`, `requestId`를 갖는다. 사용자 응답에는 내부 진단값이나 사설 자격 증명을 포함하지 않는다.

## 2. 포털과 티켓 API

| 요청 | 주요 입력 | 성공 결과와 권한 |
|---|---|---|
| `GET /public/forms/{slug}` | 활성 양식 슬러그 | 200 · 안전하게 공개할 양식 필드와 제한값 |
| `POST /public/forms/{slug}/submissions` | 제출 키, 봇 방지 검증 토큰, 제목·내용, 유형 또는 양식 기본 유형, 연락 이메일, 첨부 참조 | 201 · 접수 번호와 접수 시각. 동일 제출 재시도 시 200과 기존 접수 결과. |
| `POST /tickets` | 제출 키, 제목·내용·유형, 서비스 요청의 세부 유형, 선택 첨부 및 접수 범위 | 201 · 로그인한 요청자의 티켓 생성. 기존 동일 제출은 200으로 같은 티켓을 반환한다. |
| `GET /tickets` | `query`, 상태·유형·우선순위·팀·담당자·프로젝트, `cursor` | 200 · 허용 범위의 티켓 목록. 고객은 고객용 필드와 필터를 사용한다. |
| `GET /tickets/{ticketId}` | 티켓 ID | 200 · 권한에 맞춘 상세와 타임라인. 담당자 전용 데이터는 담당자용 응답에만 넣는다. |
| `PATCH /tickets/{ticketId}` | 버전, 유형·세부 유형·긴급도·영향도·담당 팀·담당자 | 200 · 우선순위 재계산, 변경 이력과 새 버전 반영 |
| `POST /tickets/{ticketId}/transitions` | 버전, 목표 상태, 필요 사유. 해결에는 공개 안내를 포함 | 200 · 전이 결과, 새 버전과 필요한 공개 대화·알림 작업 |
| `POST /tickets/{ticketId}/messages` | 본문, `public` 또는 `internal`, 첨부·멘션 참조 | 201 · 역할별 허용 공개 범위 적용. 고객 답변으로 대기가 해제되면 티켓 상태도 함께 반영한다. |
| `POST /tickets/{ticketId}/time-entries` | 작업일, 양의 정수 분, 작업 설명 | 201 · 담당자의 투입시간 기록. 조회 시 실제 투입시간 합계에 반영한다. |
| `PATCH /tickets/{ticketId}/time-entries/{entryId}` | 항목 버전, 작업일·분·설명 | 200 · 수정 권한 검사 후 감사 이력과 합계 갱신 |

공개 접수 결과 예시

```json
{
  "receiptNumber": "TKT-104",
  "submittedAt": "2026-12-09T01:00:00Z"
}
```

첨부 초기화는 로그인용 `POST /uploads`와 공개 양식용 `POST /public/forms/{slug}/uploads`에서 처리한다. 둘 다 파일명·형식·크기를 받고, 업로드 주소와 유효 기간이 있는 임시 참조를 반환한다. 티켓이나 답변을 저장할 때 업로드 완료 여부와 권한 범위를 확인해 파일을 연결한다. 읽기는 `GET /attachments/{attachmentId}`에서 권한을 검사한 후 파일을 제공한다.

### 상태와 시간 값

| 티켓 API 값 | 화면 표시 |
|---|---|
| `new` | 접수 |
| `in_progress` | 처리 중 |
| `waiting_for_requester` | 답변 대기 |
| `resolved` | 해결 |
| `closed` | 종료 |

| 유형 API 값 | 화면 표시 |
|---|---|
| `incident` | 장애 |
| `bug` | 버그 |
| `service_request` | 서비스 요청 |
| `improvement` | 개선 요청 |

서비스 요청은 `subtype`을 가진다. 값은 운영 설정의 세부 유형 목록에서 오며 기본값은 `inquiry`(일반 문의)다. 다른 유형에 `subtype`을 보내거나 목록에 없는 값을 보내면 422다. 담당자용 티켓 상세는 서버가 계산한 `resolutionTrack`(`general`·`code_change`·`no_deploy`)과 요청자 연락 방식 `requesterContact`(`account`·`email`·`none`)를 포함한다.

티켓 상세에서 권한이 있는 사용자에게 첫 응답·대기·해결 경과시간과 실제 투입시간을 분 단위로 제공한다. 완료 시각이 없는 경과시간은 값과 진행 여부를 구분해 전달한다. 화면 표시는 [기능 명세서](FSD.md)의 계산 기준을 따른다.

## 3. 프로젝트와 운영 API

| 요청 | 주요 입력 | 성공 결과 |
|---|---|---|
| `GET /projects`, `POST /projects` | 이름·상태 필터 또는 필수 이름, 선택 담당자·목표·목표일·허용 저장소 | 200 · 접근 가능한 프로젝트 목록 또는 201 · 프로젝트 생성 |
| `GET /projects/{projectId}`, `PATCH /projects/{projectId}` | 프로젝트 ID, 변경 시 버전·담당자·목표·목표일·저장소 | 200 · 프로젝트 개요 또는 변경 결과. 개요에 진행 중 릴리스 주기와 그 주기의 현재 단계, 백로그 티켓·작업 수, 다음 마일스톤·예정일, 상태별 작업 수, 전체·완료 수, 막힌 작업과 연결 티켓 수를 포함한다 |
| `GET /projects/{projectId}/cycles`, `POST /projects/{projectId}/cycles` | 상태 필터 또는 이름, 선택 목표일 | 200 · 릴리스 주기 목록 또는 201 · 새 주기. 진행 중인 주기가 있으면 생성은 422 |
| `POST /projects/{projectId}/cycles/{cycleId}/completion` | 주기 버전 | 200 · 주기 완료. 고객 안내 단계가 충족되지 않았으면 422 |
| `POST /projects/{projectId}/milestone-confirmations` | 프로젝트 버전, 주기 ID, 단계, 확인 근거 | 201 · 범위 확정 또는 해당 티켓이 없는 단계의 확인 기록. 집계 가능한 티켓이 있으면 서버가 그 결과를 적용한다. |
| `GET /projects/{projectId}/tasks`, `POST /projects/{projectId}/tasks` | 상태 필터 또는 필수 제목, 선택 담당자·시작일·종료일. 기본값은 할 일·0% | 200 · 작업 목록 또는 201 · 작업 생성 |
| `PATCH /projects/{projectId}/tasks/{taskId}` | 작업 버전, 제목·담당자·상태·시작일·종료일·진척률·주기 ID 변경 | 200 · 변경된 작업. GitHub 이슈에 연결된 작업의 제목·담당자·완료 전환을 바꾸려 하면 422 |
| `GET /projects/{projectId}/tickets` | 상태 등 목록 조건 | 200 · 연결 티켓 목록. 원본 티켓 권한에 따라 개발용 요약 또는 접근이 허용된 범위를 보여 준다. |
| `PUT /tickets/{ticketId}/project-link` | 버전, 주 프로젝트 ID, 선택 작업 ID, 선택 주기 ID | 200 · 프로젝트·작업·주기 연결 변경. 주기 ID를 생략하면 백로그에 둔다. 다른 프로젝트의 주기나 완료된 주기는 422 |
| `GET /tickets/{ticketId}/change-set`, `POST /tickets/{ticketId}/change-set/items` | 조회, 또는 집합 버전과 PR 제외·커밋이나 릴리스 참조 추가, 필수 사유 | 200 · 해결 경로, 변경 집합 버전, 포함된 PR·병합 커밋, 제외 항목과 사유. 변경 시 새 집합 버전 |
| `POST /tickets/{ticketId}/qa-results` | 변경 집합 버전, 결과, 근거 링크 또는 메모 | 201 · QA 결과와 기록 시점의 변경 집합. 집합 버전이 다르면 409, 집합이 비었거나 코드 변경 경로가 아니면 422 |
| `POST /tickets/{ticketId}/deploy-verifications` | QA 결과 ID, 확인 시각, 반영 버전 또는 배포 참조, 결과, 수동 확인이면 근거 | 201 · 최신 QA 통과에 대응하는 운영 반영 확인 기록. 참조한 QA가 최신 통과가 아니거나, 연동된 배포 참조에 변경 집합이 포함되지 않거나, 근거가 빠지면 422 |
| `GET /admin/config/{section}`, `PUT /admin/config/{section}` | 설정 구역, 변경 시 해당 유형의 입력과 버전 | 200 · 고객사·소속·양식·배정·기한 설정 조회 또는 저장. 구역별 세부 스키마는 구현 첫 작업에서 확정한다. |
| `GET /admin/integration-jobs`, `POST /admin/integration-jobs/{jobId}/retry` | 상태 필터 또는 재처리 사유 | 200 · 허용 범위의 작업 조회 또는 202 · 상태에 맞춘 재처리·대조 작업 수락 |

## 4. GitHub 연동 계약

| 요청 | 주요 입력 | 성공 결과 |
|---|---|---|
| `POST /tickets/{ticketId}/github-transfers/preview` | 버전, 확인할 제목·개발용 요약 | 200 · 현재 저장소와 최종 전송본을 보여 주고, 이를 승인에 사용할 미리보기 식별값을 반환한다. |
| `POST /tickets/{ticketId}/github-transfers` | 이관 요청 키, 확인한 미리보기 식별값 | 202 · 작업 ID와 이관 상태. 기존 동일 작업이나 연결은 200으로 반환한다. 미리보기 이후 대상이나 전송 필드의 근거가 달라졌으면 409로 다시 확인한다. |
| `GET /tickets/{ticketId}/github-transfers/{transferId}` | 이관 ID | 200 · 아래 표의 이관 상태, 현재 허용되는 명령, 허용된 진단 메시지, 연결 시 이슈·PR 정보 |
| `POST /webhooks/github` | GitHub 원본 바이트, `X-Hub-Signature-256`, `X-GitHub-Delivery`, `X-GitHub-Event` | 202 · 검증 후 작업 수락. 동일 전달과 무관한 이벤트는 204로 응답한다. 검증 실패는 401 또는 403을 반환한다. |

| 이관 API 값 | 화면 표시 | 의미와 허용 명령 |
|---|---|---|
| `queued` | 이관 대기 | 이관 요청과 작업이 등록됐다. |
| `in_progress` | 이관 중 | 워커가 작업을 인수했다. |
| `linked` | 연결됨 | 이슈 연결이 확정됐다. |
| `not_created` | 실패 | 미생성이 확정됐다. 다시 시도를 허용한다. |
| `needs_review` | 확인 필요 | 생성 결과가 불명이다. 기존 이슈 대조, 조건을 충족하면 미생성 확정·수동 연결을 허용한다. |

기능 명세의 "미생성 확정"은 `not_created`, "결과 불명"은 `needs_review`, "연결 완료"는 `linked`다.

### 관리자 설치 연결과 사용 저장소

| 요청 | 계약 |
|---|---|
| `POST /admin/github/installations/start` | 관리 권한을 확인하고 관리자 세션·워크스페이스와 묶은 일회성 state와 GitHub 설치 URL을 반환한다. |
| `GET /integrations/github/setup` | 설치 후 복귀 경로. state와 관리자 세션을 확인하고 GitHub 사용자 인증을 통해 해당 사용자의 설치 접근 및 설치 계정을 검증한 뒤 연결한다. 취소·만료·검증 실패 시 기존 설정을 유지한다. |
| `GET /admin/github/installation` | 연결 상태, 설치 계정, 접근 가능한 저장소 ID·표시 이름(페이지 단위), 허용 ID와 설정 버전을 반환한다. 미연결 시 저장소 목록은 비어 있다. |
| `PUT /admin/github/installation/repositories` | 설정 버전과 사용할 저장소 ID 전체로 목록을 교체한다. 빈 목록도 유효하다. 권한 없음은 403, 버전 충돌은 409, 설치 범위 밖 ID는 422이며 일부만 저장하지 않는다. |
| `GET /projects/repository-options` | 프로젝트 생성·설정 권한자가 현재 워크스페이스에서 선택할 수 있는 저장소의 ID와 이름을 조회한다. |

프로젝트 저장과 이관 실행 시 서버는 유효 설치와 허용 저장소 ID를 재확인한다. 설치 중지·삭제와 저장소 접근 제거를 반영하고 과거 이관 참조는 보존한다. 설치 복귀 URL의 installation_id는 단독으로 연결 권한을 증명하지 않는다. [GitHub 설치 후 복귀 URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url) · [설치 저장소 접근 변경](https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps)

### 전송 필드와 권한

설치 권한 범위 내에서 **Issues 쓰기**, 관련 PR 상태 조회에 필요한 **Pull requests 읽기**를 사용한다. F-12와 F-24의 검사·릴리스·배포 결과 수신에는 읽기 권한(검사, 배포, 릴리스 조회용 저장소 내용)이, GitHub Projects 등록에는 조직 Projects 권한이 더 필요하다. 배포를 일으키는 Actions 쓰기 권한은 요청하지 않는다. 권한을 나중에 추가하면 설치마다 재승인이 필요하므로 정확한 권한 이름과 전체 목록은 GitHub 문서로 확인해 M3 첫 설치 전에 확정한다. 프로젝트 설정이 실제 설치·저장소 범위와 일치하는지 확인한다. 이관 요청에서는 담당자가 확인한 제목과 개발용 요약, 저장소의 공개 범위에 맞춘 원본 티켓 참조, 응답 유실 복구에 쓰는 불투명 식별표를 보낸다. 고객 연락처와 내부 답변·첨부는 기본 전송 허용 목록에 넣지 않는다. [GitHub App 설치 인증](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation) · [이슈 생성 API](https://docs.github.com/en/rest/issues/issues#create-an-issue)

### 실패와 복구

| 상황 | 처리 |
|---|---|
| 이관 중복 | 티켓·저장소의 기존 이관 요청을 먼저 찾고, DB 고유 제약으로 동시 요청을 하나로 수렴시킨다. |
| GitHub 생성 응답 유실 | 생성 시도 사실을 보존하고 **확인 필요**로 전환한다. 같은 저장소에서 요청 식별표와 생성 주체를 대조한 뒤 알려진 이슈를 연결한다. 재처리는 생성 여부 대조부터 시작한다. |
| 요청 제한·일시 오류 | 생성 실행 여부가 명확한 경우 서버가 안내한 대기 또는 재시도 정책을 적용한다. 생성 여부가 불명확하면 대조 흐름으로 이동한다. |
| 저장소 접근 권한 변경 | 설정을 확인할 오류로 표시한다. 관리자 확인 이후 새 처리 가능 여부를 평가한다. |
| 동일 전달·이벤트 역순 | 수신 기록의 전달 식별값을 중복 제거에 사용한다. 최종 상태가 충돌하면 GitHub 현재 상태를 확인해 현재 표시값을 결정한다. |
| 관련 PR 판단 | GitHub상 연결이 확인된 PR만 해당 티켓에 반영한다. PR 제목이 비슷하다는 이유로 연결하지 않는다. |

웹훅의 HMAC 검증에는 파싱 전 원본 요청을 사용한다. 검증·저장 후 빠르게 응답하고 실제 동기화는 워커가 처리한다. PR 병합과 이슈 종료는 개발 이력에 반영하고, 고객 티켓의 해결과 종료는 기능 명세의 배포 확인 조건을 적용한다. [GitHub 웹훅 검증](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) · [웹훅 처리 지침](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)

## 5. 메일과 확정할 계약

메일 워커는 조직과 수신자 조건을 확인한 작업의 템플릿을 발송한다. 계정이 있는 요청자의 공개 답변·해결 안내와 담당자 배정·멘션 알림을 지원한다. 회신 이메일이 있는 계정 없는 요청자에게도 접수 확인·공개 답변·해결 안내를 보내고, 회신 주소에 티켓별 불투명 회신 토큰을 넣는다. `requesterContact`가 `none`이거나 무효 접수로 종료한 티켓에는 고객 알림 작업을 만들지 않는다. 배달 실패는 티켓 저장을 취소하지 않으며, 재시도 가능 여부와 최종 결과는 운영 조회에 반영한다. 회신 토큰의 유효 기간, 메일·파일·인증 제공사, 페이지 크기와 업로드 한도, 정책별 TTL은 구현 착수 때 확정한다.

## 6. 이번 출시의 이메일·SLA·개발 연동·운영 API 계약안

경로는 동일한 `/api/v1` 기준이다. 관리자 설정은 기존 `/admin/config/{section}`에 필요한 항목을 추가한다. 아래 계약은 구현 시 제공사와 인증 방식이 확정되면 세부 스키마를 보완한다.

| 기능 | 요청 | 입력과 결과 |
|---|---|---|
| F-10 | `POST /webhooks/email/{mailboxId}` | 공급자 인증 정보, 외부 메시지 ID, 발신 주소, 수신 주소의 회신 토큰, 메시지 참조, 내용, 첨부. 검증·저장 후 202를 반환하고 워커가 새 티켓 생성 또는 기존 답장 연결을 수행한다. |
| F-10 | `GET /admin/email-deliveries`, `POST /admin/email-deliveries/{deliveryId}/reprocess` | 운영자가 수신 상태와 티켓 연결을 조회한다. 보류 건은 검토한 범위를 기준으로 재대조하며, 기존 메시지 식별값을 유지한다. |
| F-11 | `GET /tickets/{ticketId}/sla` | 현재 정책 버전, 기한, 유효 업무시간과 대기·초과 상태를 반환한다. 권한 있는 운영자의 설정 변경은 기존 관리자 설정 API를 사용한다. |
| F-11 | `GET /projects/{projectId}/schedule` | 요청 기간과 프로젝트 ID를 받아 열람 가능한 작업의 시작·종료 예정일, 상태, 진척률을 반환한다. |
| F-12 | 기존 `POST /webhooks/github`, `GET /tickets/{ticketId}/development-events` | GitHub의 PR 검사·릴리스·배포 상태를 받아 저장하고, 확인된 연결에 한해 내부 티켓에서 조회한다. 대상 Project 등록은 이관 완료 후 워커가 처리한다. |
| F-13 | `POST /webhooks/monitoring/{sourceId}` | 등록된 소스의 인증 정보와 이벤트 ID, 서비스·환경, 발생 시각을 확인한다. 유효한 신규 이벤트를 수락하고 같은 소스의 재전송은 기존 결과에 연결한다. |
| F-13 | `GET /problems`, `POST /problems`, `GET /problems/{problemId}`, `PATCH /problems/{problemId}` | 문제 목록·상세, 제목·서비스·관찰 증상·원인·담당자·상태를 관리한다. 생성 필수값은 제목·서비스·관찰 증상이며 초기 상태는 조사 대기다. `PUT /problems/{problemId}/tickets/{ticketId}`와 `PUT /problems/{problemId}/tasks/{taskId}`는 각 리소스의 권한을 검사하여 관련 티켓과 재발 방지 작업을 연결한다. |
| F-14 | `GET /public/faq`, `GET /public/faq/{slug}` | 게시된 공개 FAQ를 조회한다. 고객용 검색 결과와 상세에 같은 공개 범위를 적용한다. |
| F-14 | `GET /knowledge-articles`, `POST /knowledge-articles`, `GET /knowledge-articles/{articleId}`, `PATCH /knowledge-articles/{articleId}` | 권한을 적용한 내부 목록·상세와 문서 작성, 공개 범위와 초안→검토 중→게시됨 전이를 지원한다. 게시 문서를 편집하면 초안으로 전환한다. 승인 권한을 검사하고 고객에게는 게시된 공개 FAQ만 반환한다. `PUT /tickets/{ticketId}/knowledge-links/{articleId}`는 추가 연결 시 두 리소스의 권한을 확인한다. |

### 연동 확인 기준

- **메일 답장** — 주소의 접수 범위, 응답 참조, 발신자 권한을 함께 대조한다. 계정 없는 요청자의 답장은 회신 토큰과 티켓에 저장한 회신 이메일이 모두 일치할 때만 연결한다. 미확인 메일은 수신 이력에서 보류 및 재처리할 수 있다.
- **GitHub Projects** — 설치 또는 권한 있는 연결이 대상 Project를 수정할 수 있는지 확인하고, 같은 이슈를 중복 등록하지 않는다. 릴리스·배포 이벤트는 확인된 이슈·PR 또는 배포 참조를 사용하며, 환경별 결과와 승인·롤백을 구분한다. [GitHub Projects API](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects) · [GitHub 웹훅 이벤트](https://docs.github.com/en/webhooks/webhook-events-and-payloads#deployment_status)
- **모니터링** — 소스 인증과 범위를 검증하고, 소스의 이벤트 ID로 중복을 제거한다. 여러 경보를 묶을 때 서비스·환경과 활성 장애를 같이 확인한다.

## 7. 지원 운영 API 계약안

| 기능 | 요청 | 입력과 결과 |
|---|---|---|
| F-15 | `GET /tickets/{id}/relations`, `POST /tickets/{id}/relations`, `DELETE /tickets/{id}/relations/{relationId}` | 양쪽 티켓에 접근 가능한 담당자가 관련·중복 유형과 대상·대표 티켓을 설정한다. 조회는 200, 생성은 201, 삭제는 204를 반환한다. 기존 관계, 자기 연결, 연쇄·순환 및 이관 충돌을 검사한다. |
| F-16 | `POST /tickets/{id}/no-deploy-dispositions` | 버전, 사유 코드, 근거, 공개 안내를 받는다. 사유 코드는 해결형 `already_fixed`·`config_change`와 종료형 `duplicate`·`cannot_reproduce`·`approval_rejected`·`withdrawn`·`invalid`다. `invalid`는 공개 안내를 받지 않는다. 중복은 대표 연결을, 승인 거절은 거절 기록을 검증한다. 병합된 연결 PR이 있는데 `duplicate`가 아니면 422다. 200으로 결과 분류와 바뀐 티켓 상태를 반환한다. |
| F-17 | `POST /tickets/{id}/resolution-feedback`, `PUT /admin/config/resolution-policies` | 권한 있는 요청자가 해결 제안 버전과 수락·미해결 상태를 보낸다. 미해결은 사유를 함께 받는다. 200으로 종료 또는 처리 중 상태를 반환한다. 운영 설정에서 고객사별 무응답 종료 사용 여부와 기간을 관리한다. |
| F-18 | `GET /portal/catalog`, `GET /admin/config/request-forms`, `PUT /admin/config/request-forms` | 접근 가능한 유형·FAQ·티켓 진입점과 진입점마다 매핑된 유형·세부 유형을 반환한다. 운영 설정은 공개 범위, 기본 팀, 필수 항목, 양식 버전을 관리하며 제출 시 같은 규칙을 적용한다. |
| F-19 | `GET /ticket-views`, `POST /ticket-views`, `PATCH /ticket-views/{id}`, `POST /tickets/bulk-team-assignment` | 보기 이름, 개인·팀 범위, 필터를 저장한다. 일괄 배정은 명시한 티켓 ID·버전과 대상 팀을 받고 200으로 권한을 재검사한 건별 결과를 반환한다. |
| F-20 | `GET /tickets/queue-summary` | 허용 범위에서 미배정·답변 대기·SLA 초과 건수와 대응하는 목록 필터를 반환한다. |
| F-21 | `GET /tickets/{id}/ola`, `GET /admin/config/ola-policies`, `PUT /admin/config/ola-policies` | 팀별 기한 설정을 저장하고 티켓의 현재·과거 팀 구간, 기한, 초과 여부를 반환한다. |
| F-22 | `GET /tickets/{id}/approval`, `POST /tickets/{id}/approval-decisions`, `POST /tickets/{id}/approval-requests`, `PUT /admin/config/approval-policies` | 허용된 역할에 요청 요약과 승인 상태를 제공한다. 지정 승인자가 승인 또는 거절 사유를 제출하면 최신 판단을 반환한다. 거절 뒤에는 담당자가 보완 내용과 함께 새 승인 요청을 만들 수 있고(201), 대기 중인 요청이 있으면 422다. 운영 설정에서 세부 유형별 승인 조건과 승인자를 관리한다. 처리 시작·이관은 승인 조건을 동일하게 적용한다. |

이관 시 중복 관계나 미승인 상태가 작업 진행을 막는 경우, 오류 코드와 필요한 조치를 담당자에게 돌려준다. 관계와 승인 응답은 대상 티켓을 열람할 수 없는 사용자에게 원본 데이터나 존재 여부를 드러내지 않는다.

## 8. 화면 동작별 계약 예시

아래는 §1의 공통 응답과 §3~4의 프로젝트·GitHub 계약에 적용할 JSON 설계 예시다. 리소스 ID는 예시 값이다.

### 티켓에서 프로젝트와 작업을 연결할 때

`PUT /api/v1/tickets/t_104/project-link` 요청은 티켓 버전과 주 프로젝트를 전달한다. 작업 선택을 해제하면 `taskId`를 null로 보낸다.

```json
{"expectedVersion":7,"projectId":"p_auth","taskId":"task_login"}
```

| 결과 | 응답과 화면 처리 |
|---|---|
| 200 | 변경 후 `ticketId`, `version`, `projectId`, `taskId`를 반환한다. 담당자 상세와 프로젝트 연결 목록을 갱신한다. |
| 404 | 선택한 리소스가 조회 범위 밖이면 이름과 소속을 포함하지 않는다. |
| 409 | `VERSION_CONFLICT`. 최신 티켓을 다시 읽고 사용자가 연결 변경을 재확인한다. |
| 422 | 볼 수 있는 작업이 다른 프로젝트 소속이면 아래와 같이 응답한다. 기존 연결은 보존하고 작업을 다시 선택하게 한다. |

```json
{"error":{"code":"VALIDATION_FAILED","message":"선택한 프로젝트의 작업을 선택하세요.","fields":{"taskId":"프로젝트 소속이 일치하지 않습니다."}},"requestId":"req_example"}
```

### 관리자가 허용 저장소를 저장할 때

`PUT /api/v1/admin/github/installation/repositories`는 설정 버전과 GitHub 저장소 ID의 전체 목록을 받는다. 예시는 설치에서 승인한 두 저장소 중 하나만 허용하는 요청이다.

```json
{"expectedVersion":3,"repositoryIds":["90123"]}
```

성공 시 200으로 새 설정 버전과 허용 ID를 반환한다. 빈 배열을 저장하면 프로젝트에서 새로 선택할 저장소가 0개가 된다. GitHub 접근 철회와 저장이 겹치면 최신 범위를 검사하고 잘못된 ID가 포함된 요청 전체를 422로 거절한다. 선택 화면을 다시 여는 시점과 이관 워커의 실행 시점에도 같은 허용 기준을 적용한다.

## 9. 고객사 위젯·AI 분류·이관 복구 계약

아래 경로도 `/api/v1` 기준이다. 브라우저에는 위젯 공개 키만 전달한다. 위젯 설정과 접수는 M1이며 요청 필드와 오류는 [상세 API 명세 §5.4·6.4](API명세/01_API명세.md)에 따른다.

| 요청 | 입력·권한 | 결과 |
|---|---|---|
| `GET /admin/projects/{id}/widget` · `PUT /admin/projects/{id}/widget` | 프로젝트 관리 권한. 변경 시 설정 버전, 활성 상태, 허용 HTTPS 출처. 최초 설정 시 고객사 전용 양식 ID | 200 · 프로젝트 키·고객사·양식·정규화된 출처·설치 예시. 버전 충돌은 409 |
| `GET /public/widgets/{key}` | 활성 키와 허용 Origin | 200 · 공개 유형·세부 유형과 봇 검증 사이트 키. 고객사 내부 데이터는 포함하지 않는다. |
| `POST /public/widgets/{key}/submissions` | 요청 출처, Idempotency-Key, 봇 방지 검증 토큰, 공개 유형·제목·내용·선택 이메일. 서버가 키로 고객사·프로젝트와 양식을 결정 | 201 · 접수 번호·접수 시각·회신 가능 여부(`canReceiveReply`), 동일 입력 재전송은 200. 재사용 키의 입력 차이는 409. 출처 거절 403, 입력 오류 422, 요청 한도 429. 상세·조회 토큰은 반환하지 않는다. |
| `GET /tickets/{id}/triage` · `POST /tickets/{id}/triage/runs` | 담당 범위 확인. 목록은 추천 원본·모델·시각·처리 상태와 수동 결정 이력을 제공한다. 생성 요청은 동일 실행 키로 재시도 | 200 조회 또는 202 추천 작업 접수. 외부 모델 실패는 해당 작업에 기록한다. |
| `POST /tickets/{id}/triage/decisions` | 티켓 버전, 수락·수정, 참조 추천 ID(추천 없이 수동 입력 가능), 허용 유형·팀과 필수 사유 | 200 · 최종 유형·팀·새 버전. 수락 시 서버가 해당 티켓의 추천 값을 사용한다. 충돌 409, 범위 밖 팀·사유 누락 422 |
| `POST /tickets/{id}/github-transfers/{transferId}/retry` · `POST /tickets/{id}/github-transfers/{transferId}/reconcile` | 이관 권한 및 현재 설치·저장소 범위 재검증. 동일 이관 잠금과 식별표 사용 | 202 · 재시도는 미생성 확정, 대조는 결과 불명 상태에서만 수락한다. 이미 연결되면 200으로 기존 연결 반환. 재시도는 생성 전에 대조를 다시 수행한다. 허용되지 않은 상태의 명령은 409. 운영 설정의 작업 재처리도 이 분기를 적용한다. |
| `POST /tickets/{id}/github-transfers/{transferId}/confirm-not-created` · `POST /tickets/{id}/github-transfers/{transferId}/manual-link` | 관리자 권한, 이관 버전, 필수 사유. 수동 연결은 이슈 번호 | 200 · 미생성 확정은 `needs_review`에서 직전 대조가 0건이고 마지막 생성 시도 뒤 대기 시간이 지났을 때만 `not_created`로 바꾼다. 수동 연결은 같은 설치·저장소의 이슈이고 다른 티켓에 연결되지 않았을 때 `linked`로 바꾼다. 조건 불충족은 422, `needs_review`가 아닌 상태는 409 |

## 10. 신규 개발 흐름 계약 (F-23·F-24)

아래 경로도 `/api/v1` 기준이다. 작업 이슈의 상태 값과 복구 분기는 §4의 이관 상태 표와 §9의 재시도·대조·미생성 확정·수동 연결을 그대로 따른다.

| 요청 | 입력·권한 | 결과 |
|---|---|---|
| `POST /projects/{projectId}/tasks/{taskId}/github-issue/preview` | 프로젝트 쓰기 권한, 작업 버전, 제목·본문 | 200 · 대상 저장소와 최종 전송본, 미리보기 식별값 |
| `POST /projects/{projectId}/tasks/{taskId}/github-issue` | Idempotency-Key, 미리보기 식별값 | 202 · 작업 ID와 상태. 기존 동일 요청이나 연결은 200. 저장소 미설정·사용 해제는 422 |
| `GET /projects/{projectId}/tasks/{taskId}/github-issue` | 작업 열람 권한 | 200 · 연결 출처(`created`·`imported`), 상태, 이슈 번호·링크, GitHub 담당자, 마지막 동기화 시각, 연결 끊김 여부 |
| `POST /projects/{projectId}/tasks/{taskId}/github-issue/{command}` | `retry`·`reconcile`은 프로젝트 쓰기 권한, `confirm-not-created`·`manual-link`는 관리자 권한과 사유 | §9와 같은 상태 조건과 응답 |
| `GET /projects/{projectId}/issue-import` · `PUT /projects/{projectId}/issue-import` | 프로젝트 관리 권한. 변경 시 설정 버전, 사용 여부, 라벨 또는 마일스톤 | 200 · 가져오기 설정과 최근 실행 결과. 범위 없이 켜려 하면 422, 버전 충돌은 409 |
| `POST /projects/{projectId}/issue-import/runs` | 프로젝트 관리 권한, 실행 키 | 202 · 범위 안의 열린 이슈 가져오기 작업 수락. 같은 실행 키는 기존 결과 반환 |
| `GET /admin/config/github-users` · `PUT /admin/config/github-users` | 관리자 권한. GitHub 계정 ID와 unknot 사용자 대응, 설정 버전 | 200 · 대응 목록. 한 GitHub 계정은 사용자 하나에만 대응 |
| `GET /projects/{projectId}/deployments` | 프로젝트 열람 권한, 환경·결과 필터, `cursor` | 200 · 릴리스 버전, 환경, 결과, 시각, 대상 커밋, 롤백 여부 |
| `PUT /projects/{projectId}/cycles/{cycleId}/release` | 프로젝트 쓰기 권한, 주기 버전, 배포 기록 ID | 200 · 주기의 운영 반영 근거와 다시 계산한 단계. 운영 환경 성공 기록이 아니거나 다른 프로젝트의 기록이면 422, 완료된 주기는 422 |

GitHub 이슈 웹훅은 기존 `POST /webhooks/github`로 받는다. 워커는 저장소를 쓰는 프로젝트의 가져오기 범위와 대조해 작업을 만들거나 갱신한다. unknot이 만든 이슈의 생성 이벤트는 기존 연결로 인식해 새 작업을 만들지 않는다. 배포를 실행하거나 승인하는 요청은 제공하지 않는다.

## 11. 인증 계약 (F-01)

아래 경로도 `/api/v1` 기준이다. 로그인·재설정·초대 수락은 세션 없이 호출하므로 발신지별 요청 제한을 적용한다.

| 요청 | 입력 | 결과 |
|---|---|---|
| `POST /auth/login` | 이메일, 비밀번호 | 200 · 세션 쿠키와 사용자·역할·이동할 포털. 2단계 인증을 쓰는 계정에는 세션 대신 2단계 확인용 식별값을 준다. 실패는 계정 유무와 관계없이 같은 401. 반복 실패로 막힌 동안은 429와 다시 시도할 수 있는 시각 |
| `POST /auth/login/second-factor` | 2단계 확인용 식별값, 인증 앱 코드 또는 복구 코드 | 200 · 세션 쿠키. 틀린 코드는 401, 반복 실패는 로그인과 같은 기준으로 막는다. |
| `POST /auth/two-factor/setup` · `POST /auth/two-factor/confirm` · `DELETE /auth/two-factor` | 세션과 현재 비밀번호. 확인에는 인증 앱 코드 | 200 · 등록용 비밀값, 확인하면 복구 코드 10개(한 번만 표시). 관리자와 필수로 설정된 조직의 담당자는 해제할 수 없다(422). |
| `POST /admin/users/{userId}/two-factor/reset` | 관리자 권한, 사유. 본인 계정에는 쓸 수 없다. | 204 · 대상의 2단계 인증과 세션을 지우고 감사 이력에 남긴다. |
| `POST /auth/logout` | 세션 | 204 · 세션 종료 |
| `GET /auth/session` | 세션 | 200 · 사용자, 역할, 소속 범위, 세션 만료 시각. 세션이 없으면 401 |
| `POST /auth/password-reset/request` | 이메일 | 202 · 계정 유무와 관계없이 같은 응답. 계정이 있으면 재설정 메일 작업을 등록한다. |
| `POST /auth/password-reset/confirm` | 재설정 토큰, 새 비밀번호 | 204 · 비밀번호를 바꾸고 그 계정의 모든 세션을 끝낸다. 만료·사용된 토큰은 422, 정책에 맞지 않는 비밀번호는 422와 사유 |
| `POST /auth/password` | 세션, 현재 비밀번호, 새 비밀번호 | 204 · 변경 후 다른 세션을 끝낸다. |
| `POST /admin/invitations` · `GET /admin/invitations` · `POST /admin/invitations/{id}/resend` | 관리 권한(고객 초대는 권한 있는 담당자 포함). 이메일, 고객사 또는 팀, 역할 | 201 · 초대와 만료 시각. 이미 활성 계정인 이메일은 422. 다시 보내면 이전 링크는 무효가 된다. |
| `GET /auth/invitations/{token}` · `POST /auth/invitations/{token}/accept` | 초대 토큰. 수락 시 비밀번호와 이름 | 200 · 초대한 조직과 역할 표시, 수락하면 계정을 활성화하고 세션을 만든다. 만료·사용된 토큰은 422 |

토큰은 추측할 수 없는 임의 값으로 만들고 서버에는 해시만 저장한다. 응답과 로그에 비밀번호나 토큰을 남기지 않는다. 공개 양식과 위젯의 봇 방지 검증 토큰은 서버가 제공자에게 확인하며, 실패하면 티켓을 저장하지 않고 422를 반환한다.

## 12. 연동 API·MCP·CLI 계약 (F-25)

필드 단위 계약과 도구 목록은 [API 명세](API명세/01_API명세.md) 10장에 있다. 여기에는 요약만 둔다.

| 요청 | 입력 | 결과 |
|---|---|---|
| `Authorization: Bearer unk_…` + 티켓·메모·프로젝트·작업 경로 | 화면과 같은 본문 | 화면과 같은 응답. 토큰의 허용 범위와 계정의 조회 범위를 모두 적용한다. 로그인·관리 경로는 403 |
| `POST /mcp` | MCP 요청(도구 목록, 도구 호출) | 토큰의 허용 범위에 맞는 도구만 제공한다 |
| `GET /openapi.json` | — | 토큰으로 부를 수 있는 경로의 계약 문서 |
| `POST·GET /auth/api-tokens`, `POST /auth/api-tokens/{id}/revoke` | 세션(관리자·담당자). 이름, 허용 범위, 만료일 | 개인 토큰. 원문은 만든 응답에서만 준다 |
| `POST·GET /admin/service-accounts`, `POST /admin/service-accounts/{id}/tokens`, `GET /admin/api-tokens`, `POST /admin/api-tokens/{id}/revoke` | 관리자 세션 | 서비스 계정과 그 토큰, 조직의 모든 토큰 조회·폐기 |

CLI는 위 첫 줄의 토큰 요청을 그대로 쓴다. CLI 전용 계약은 없으며 명령 목록은 [API 명세](API명세/01_API명세.md) 10.4에 있다.

외부용 문서는 `GET /openapi.json`(계약 문서)과 `GET /docs`(Swagger UI)다. 상세는 [API 명세](API명세/01_API명세.md) 10.5.
