// 앱 출시 흐름 팸플릿: A4 여러 쪽. 1~2쪽은 요약, 3쪽부터 단계별 실제 화면과 설명. 화면에서 보고 그대로 인쇄한다.
// 흐름: 프로젝트 등록 → 개발 → 수정 → 테스트 → 배포 → 고객 문의(다시 수정으로).

import { jpegSize, themeHead } from "./helpers.mjs";

const FLOW = [
  { n: 1, name: "프로젝트 등록", line: "저장소 연결, 첫 주기 생성", where: "unknot" },
  { n: 2, name: "개발", line: "작업과 GitHub 이슈로 진행", where: "both" },
  { n: 3, name: "수정", line: "고객 티켓을 개발로 이관", where: "both" },
  { n: 4, name: "테스트", line: "자동 검사 + QA 결과 기록", where: "both" },
  { n: 5, name: "배포", line: "배포 결과가 이력에 남음", where: "both" },
  { n: 6, name: "고객 문의", line: "해결 안내, 새 문의 접수", where: "unknot" },
];

const STEPS = [
  {
    n: 1,
    name: "프로젝트 등록",
    who: "관리자 · 담당자",
    do: [
      "<b>프로젝트</b> 메뉴에서 이름, 목표, 담당자를 넣어 만듭니다. 만들면 <b>주기 1</b>이 함께 생깁니다.",
      "<b>구성원 편집</b>으로 함께 일할 사람을 넣고, <b>GitHub 저장소 → 저장소 추가</b>에서 저장소와 환경 브랜치를 등록합니다.",
      "고객사 사이트의 문의 창(위젯)을 이 프로젝트에 붙이면, 그 사이트의 문의가 이 프로젝트로 모입니다.",
    ],
    done: "개요에 GitHub 저장소가 연결되고, 주기 단계가 ‘계획’으로 보입니다.",
  },
  {
    n: 2,
    name: "개발",
    who: "프로젝트 담당 · 개발자",
    do: [
      "<b>칸반 보드</b>에 작업을 만들고 담당자와 마감일을 정합니다. 일정은 <b>타임라인</b>에서 봅니다.",
      "작업에서 <b>GitHub 이슈 만들기</b>를 하거나, <b>이슈 가져오기</b>로 정한 라벨·마일스톤의 이슈를 작업으로 받아옵니다.",
      "범위가 정해지면 <b>개발 범위 확정</b>을 누릅니다. GitHub에서 이슈를 닫으면 작업이 ‘완료’가 됩니다.",
    ],
    done: "주기의 작업이 모두 ‘완료’가 되면 단계가 QA로 넘어갑니다.",
  },
  {
    n: 3,
    name: "수정",
    who: "담당자",
    do: [
      "고객이 낸 버그 티켓을 저장소가 연결된 프로젝트와 주기에 넣습니다.",
      "<b>이관 미리보기</b>로 개발팀에 보낼 내용을 확인하고 <b>GitHub 이관 요청</b>을 합니다. 티켓에 이슈 번호가 연결됩니다.",
      "PR이 병합되면 티켓의 개발 기록에 남습니다. 고객에게 보이는 상태는 아직 ‘처리 중’입니다.",
    ],
    done: "티켓에 ‘코드 변경 티켓’ 표시와 병합된 PR이 보입니다.",
  },
  {
    n: 4,
    name: "테스트",
    who: "GitHub 자동 검사 · QA 담당",
    do: [
      "빌드·테스트는 GitHub가 PR마다 자동으로 돌리고, 결과는 연결된 PR에서 봅니다.",
      "QA 담당이 재현 절차나 완료 기준을 확인한 뒤, 티켓의 <b>QA·운영 배포 확인</b>에서 <b>QA 결과 기록</b>을 남깁니다.",
      "고칠 티켓이 없는 출시는 주기 화면에 확인 근거를 적습니다.",
    ],
    done: "‘QA 통과’가 기록되면 주기 단계가 운영 반영으로 넘어갑니다. 실패하면 앞 단계로 돌아갑니다.",
  },
  {
    n: 5,
    name: "배포",
    who: "GitHub 배포 · 운영 담당",
    do: [
      "배포는 GitHub에서 실행합니다. unknot은 배포를 실행하거나 승인하지 않고 결과만 받아 <b>배포 이력</b>에 남깁니다.",
      "담당자가 티켓에 운영 배포를 확인합니다. 배포 이력에서 고르거나 버전을 직접 적습니다.",
      "티켓 없는 출시는 운영 배포 성공 기록 하나를 주기의 근거로 지정합니다. 테스트 환경, 실패, 롤백 기록은 근거가 되지 않습니다.",
    ],
    done: "주기 단계가 고객 안내로 넘어갑니다. 근거로 삼은 배포가 롤백되면 다시 운영 반영으로 돌아갑니다.",
  },
  {
    n: 6,
    name: "고객 문의",
    who: "담당자 · 고객",
    do: [
      "담당자가 고친 내용을 공개 답변으로 알리고 티켓을 <b>해결됨</b>으로 바꿉니다. 고객이 <b>해결됐어요</b>를 누르면 종료됩니다.",
      "주기의 티켓이 모두 종료되면 ‘완료 가능’이 되고, 담당자가 <b>주기 완료</b>를 눌러 다음 주기를 엽니다.",
      "출시 뒤 새 문의는 포털, 공개 양식, 위젯, 메일로 들어와 분류됩니다. 고칠 것이 있으면 3번 수정으로 이어집니다.",
    ],
    done: "고객 티켓이 종료되고, 주기 기록에 ‘무엇을 언제 내보냈고 누구에게 알렸는지’가 남습니다.",
  },
];


// 단계별 자세한 쪽: 실제 화면(번호 상자)과 같은 번호의 설명.
// 화면은 예시 프로젝트 ‘쇼핑몰 앱 2.0’(고객사 한빛상사)으로 찍었다.
const DETAIL = [
  {
    n: 1,
    name: "프로젝트 등록",
    who: "담당자 · 관리자",
    goal: "출시할 앱 하나를 프로젝트 하나로 만들고, 함께 일할 사람과 GitHub 저장소를 묶습니다.",
    where: "왼쪽 메뉴 <b>개발·배포 → 프로젝트</b> → 오른쪽 위 <b>새 프로젝트</b>",
    rows: [
      [
        { img: "p1-new", title: "새 프로젝트 만들기", pts: [
          "<b>이름</b>: 앱이나 출시를 알아볼 이름입니다. 예: 쇼핑몰 앱 2.0",
          "<b>목표</b>: 이번 출시로 이루려는 것을 한 줄로 적습니다.",
          "<b>목표일</b>: 프로젝트 목표일입니다. 개요와 타임라인에 보입니다.",
          "<b>등록</b>: 만든 사람이 프로젝트 담당자가 되고, <b>주기 1</b>이 계획 단계로 시작합니다.",
        ] },
        { img: "p1-members", title: "구성원 편집", pts: [
          "<b>담당자</b>: 프로젝트 설정, 구성원, 주기 완료까지 할 수 있습니다. 한 명 이상 있어야 합니다.",
          "<b>구성원</b>: 작업과 티켓을 프로젝트에 잇고, 주기 단계를 바꿀 수 있습니다. 개발, QA, 운영 담당을 넣어 둡니다.",
        ] },
      ],
      [
        { img: "p1-overview", wide: true, title: "만든 뒤의 프로젝트 화면", pts: [
          "<b>구성원 편집</b>: 위 오른쪽 화면이 열립니다.",
          "<b>저장소 설정</b>은 캡처 당시 메뉴입니다. 현재는 <b>GitHub 저장소 → 저장소 추가</b>에서 허용된 저장소와 dev·stage·prod 브랜치를 고릅니다.",
          "<b>GitHub 저장소</b>: 연결되면 여기에 저장소 이름이 보입니다.",
          "<b>연결된 티켓</b>: 이 프로젝트로 분류된 고객 티켓 수입니다. 숫자를 누르면 목록이 열립니다.",
        ] },
      ],
    ],
    done: "개요에 GitHub 저장소 이름이 보이고, 아래 주기 단계가 ‘계획’입니다.",
    warn: "저장소 목록이 비어 있으면 관리자가 <b>운영 설정 → GitHub</b> 탭에서 GitHub App을 연결하고 저장소 사용을 허용해야 합니다.",
  },
  {
    n: 2,
    name: "개발",
    who: "프로젝트 구성원 · 개발자(GitHub)",
    goal: "출시 범위를 작업으로 나누고, 실제 개발은 GitHub 이슈로 진행합니다. 이슈를 닫으면 unknot의 작업이 완료됩니다.",
    where: "프로젝트의 <b>칸반 보드</b> · <b>타임라인</b>",
    rows: [
      [
        { img: "p2-board", wide: true, mh: 58, title: "작업 보드", pts: [
          "<b>새 작업</b>: 제목, 담당자, 시작일·마감일, 주기를 정해 만듭니다.",
          "<b>작업 카드</b>: 오른쪽 위 <b>#1</b>은 연결된 GitHub 이슈 번호입니다. 담당자, 마감일, 진행 막대가 함께 보입니다.",
          "<b>백로그</b>: 아직 주기에 넣지 않은 작업입니다. <b>가져옴</b>은 GitHub에서 정한 라벨이나 마일스톤의 이슈를 <b>이슈 가져오기</b>로 받아온 것입니다.",
        ] },
      ],
      [
        { img: "p2-issue", mh: 74, title: "작업에서 GitHub 이슈 만들기", pts: [
          "<b>제목</b>: 처음에는 작업 제목이 들어 있습니다.",
          "<b>본문</b>: 작업 주소가 들어가고, 개발자에게 필요한 내용을 더 적습니다.",
          "<b>이슈 만들기</b>: 저장소에 이슈가 생기고 작업과 이어집니다.",
        ] },
        { img: "p2-task", mh: 74, title: "이슈와 연결된 작업", pts: [
          "제목과 완료는 GitHub 이슈를 따릅니다. 완료하려면 GitHub에서 이슈를 닫습니다.",
          "<b>상태</b>(할 일·진행 중), 일정, 진행률, 담당자는 여기서 바꿀 수 있습니다.",
          "<b>GitHub 이슈</b>: 이슈 번호와 열림·닫힘, GitHub 담당자가 보입니다.",
        ] },
      ],
    ],
    done: "범위를 정한 뒤 주기 단계의 <b>개발 범위 확정</b>을 누르고, 주기의 작업이 모두 ‘완료’가 되면 단계가 QA로 넘어갑니다.",
    warn: "이슈와 연결된 작업은 unknot에서 ‘완료’로 바꿀 수 없습니다. GitHub에서 이슈를 닫습니다. GitHub 담당자가 비어 보이면 관리자가 GitHub 계정과 사용자를 이어 둡니다.",
  },
  {
    n: 3,
    name: "수정",
    who: "지원 담당자 → 개발자",
    goal: "고객이 알려 온 버그를 개발팀의 GitHub 이슈로 넘기고, 고친 PR이 그 티켓에 자동으로 기록되게 합니다.",
    where: "티켓 화면 → 오른쪽 <b>분류·배정</b>에서 프로젝트·주기 지정 → 본문 <b>개발</b> 항목의 <b>GitHub 이슈로 이관</b>",
    rows: [
      [
        { img: "p3-transfer", wide: true, title: "이관 미리보기: 이슈 제목과 개발용 요약을 적고 미리보기를 누른 화면", pts: [
          "<b>대상 저장소</b>: 티켓의 프로젝트에 연결된 저장소입니다. 비공개인지 공개인지 함께 보입니다.",
          "<b>이슈 본문</b>: 개발용 요약에 재현 절차, 기대 결과, 환경이 붙어 이대로 GitHub에 갑니다. 고객 연락처, 고객사 이름, 내부 메모, 첨부는 보내지 않습니다.",
          "<b>이관</b>: GitHub에 이슈가 만들어지면 티켓과 연결됩니다. 내용을 고치려면 <b>고치기</b>를 누릅니다.",
        ] },
      ],
      [
        { img: "p3-dev", title: "이관 뒤 티켓의 개발 항목", pts: [
          "<b>연결됨</b>: 저장소와 이슈 번호(#5), 이슈 상태가 보입니다. 이슈 번호를 누르면 GitHub로 갑니다.",
          "<b>연결된 PR</b>: 개발자가 이 이슈를 닫는 PR(예: fix #5)을 병합하면 <b>병합됨</b>으로 붙습니다.",
        ] },
        { text: true, title: "개발자가 하는 일 (GitHub)", body: [
          "이관된 이슈를 보고 원인을 찾아 고칩니다.",
          "PR 설명에 <b>fix #이슈번호</b>처럼 이슈를 닫는 말을 넣습니다. 그래야 병합될 때 티켓에 이어집니다.",
          "PR을 병합하면 unknot 티켓에 기록이 남습니다. 따로 알릴 필요가 없습니다.",
        ] },
      ],
    ],
    done: "개발 항목에 ‘연결됨’과 병합된 PR이 보입니다. 이제 이 티켓은 <b>코드 변경 티켓</b>이라 QA와 운영 배포 확인을 채워야 해결할 수 있습니다.",
    warn: "같은 문제로 여러 고객이 문의했다면, 관련·중복 티켓에서 하나를 대표로 정하고 대표 티켓에서만 이관합니다. 고객에게는 이슈와 PR이 보이지 않고 상태는 계속 ‘처리 중’입니다.",
  },
  {
    n: 4,
    name: "테스트",
    who: "GitHub 자동 검사 · QA 담당",
    goal: "자동 빌드·테스트는 GitHub가 돌리고, 사람이 확인한 결과는 티켓에 ‘QA 결과’로 남깁니다.",
    where: "티켓 화면 → <b>QA·운영 배포 확인</b> · <b>개발 이벤트</b>",
    rows: [
      [
        { img: "p4-qa", title: "QA·운영 배포 확인", pts: [
          "<b>변경 집합</b>: 이 티켓을 고친 PR 묶음입니다. PR이 더해지면 버전이 오르고 QA를 다시 해야 합니다.",
          "<b>QA 결과 기록</b>: 확인을 마친 QA 담당이 누릅니다.",
        ] },
        { img: "p4-ci", title: "개발 이벤트: 자동 검사 결과", pts: [
          "<b>PR 검사(CI)</b>: GitHub가 PR마다 돌린 빌드·테스트 결과가 들어옵니다. <b>성공</b>인지 먼저 봅니다.",
        ] },
      ],
      [
        { img: "p4-qa-dialog", title: "QA 결과 기록", pts: [
          "<b>결과</b>: 통과 또는 실패를 고릅니다.",
          "<b>확인 내용</b>: 무엇을 어떤 기기에서 어떻게 확인했는지 적습니다. 티켓의 재현 방법을 그대로 따라 해 보면 됩니다.",
          "<b>근거 주소</b>: 테스트 실행 결과나 녹화 영상 링크가 있으면 붙입니다.",
        ] },
        { text: true, title: "이렇게 확인하세요", body: [
          "PR 검사(CI)가 <b>성공</b>인지 먼저 봅니다. 실패면 개발자에게 돌려보냅니다.",
          "티켓의 <b>재현 방법</b>대로 해 봐서 <b>기대한 결과</b>가 나오는지 봅니다.",
          "같은 버전에 여러 번 기록할 수 있고, 마지막 기록이 최신입니다.",
        ] },
      ],
    ],
    done: "‘최신 QA’에 <b>통과</b>와 <b>지금 버전</b>이 보입니다. 주기의 코드 변경 티켓이 모두 통과하면 단계가 운영 반영으로 넘어갑니다.",
    warn: "QA 통과 뒤 PR이 더해져 변경 집합 버전이 오르면 QA를 다시 해야 합니다. 실패를 기록했다면 개발자가 고친 뒤 다시 기록합니다.",
  },
  {
    n: 5,
    name: "배포",
    who: "GitHub 배포 · 운영 담당",
    goal: "배포는 GitHub에서 실행합니다. unknot은 결과를 받아 기록하고, 운영 담당이 ‘이 배포에 고친 내용이 들어갔다’고 확인합니다. 브랜치를 고르고 노트를 작성하는 방법은 <a href='lessons/11-releases.html'>11장 릴리스와 배포</a>를 보세요.",
    where: "프로젝트 화면 → <b>배포 이력</b> 탭 · 티켓 화면 → <b>운영 반영 확인</b>",
    rows: [
      [
        { img: "p5-deploys", wide: true, mh: 34, title: "배포 이력: GitHub가 알려 준 배포 기록", pts: [
          "<b>운영 배포</b>: 환경 옆 <b>운영</b> 표시, 결과 <b>성공</b>, 버전, 커밋이 보입니다.",
          "<b>테스트 서버 배포</b>(staging): 기록은 남지만 운영 반영의 근거는 되지 않습니다.",
          "<b>근거로 지정한 주기</b>: 고칠 티켓 없이 기능만 내보낸 주기라면, 운영 배포 하나를 주기의 근거로 지정합니다. 주기 단계의 <b>운영 배포 지정</b>에서 합니다.",
        ] },
      ],
      [
        { img: "p5-confirm", title: "티켓의 운영 반영 확인", pts: [
          "<b>최신 QA</b>: 지금 버전이 통과해야 운영 반영을 확인할 수 있습니다.",
          "<b>운영 반영 확인</b>: 배포 이력에서 운영 배포(2.0.0)를 골라 기록한 결과입니다. 확인 시각, 근거, 사유, 기록한 사람이 남습니다.",
        ] },
        { text: true, title: "이렇게 확인하세요", body: [
          "<b>운영 반영 확인</b>을 눌러 <b>저장소 배포 기록에서 고르기</b>로 운영 배포를 고릅니다. 기록이 없으면 버전을 직접 적습니다.",
          "운영 화면에서 고친 내용이 실제로 동작하는지 보고, 확인한 내용을 사유에 적습니다.",
          "확인이 끝나면 티켓 위쪽에 <b>✓ QA 통과 ✓ 운영 반영</b>이 보입니다.",
        ] },
      ],
      [
        { img: "p5-stage", wide: true, mh: 38, title: "프로젝트의 주기 단계: 지금 QA 단계인 주기", pts: [
          "<b>QA</b>: 주기에 넣은 코드 변경 티켓 중 QA를 통과한 수입니다. 모두 통과해야 운영 반영 단계로 넘어갑니다.",
          "<b>운영 배포 지정</b>: 코드 변경 티켓이 없는 주기에서 쓰는 버튼입니다. 티켓이 있는 주기는 티켓마다 운영 반영을 확인합니다.",
        ] },
      ],
    ],
    done: "티켓에 ✓ QA 통과, ✓ 운영 반영이 보이고, 주기의 코드 변경 티켓이 모두 확인되면 단계가 고객 안내로 넘어갑니다.",
    warn: "unknot은 배포를 실행하거나 승인하지 않습니다. 근거로 삼은 배포가 롤백되면 확인이 취소되고 주기도 운영 반영 단계로 돌아갑니다.",
  },
  {
    n: 6,
    name: "고객 문의",
    who: "지원 담당자 · 고객",
    goal: "고친 내용을 고객에게 알리고 확인을 받습니다. 출시 뒤 들어온 새 문의는 다시 3번 수정으로 이어집니다.",
    where: "티켓 화면 위쪽 <b>해결</b> · 고객은 포털 <b>내 티켓</b>",
    rows: [
      [
        { img: "p6-resolved", wide: true, title: "고객이 보는 화면: 해결 안내를 받은 티켓", pts: [
          "<b>반영 버전</b>: 담당자가 해결 안내에 적은 버전(2.0.0)이 보입니다. 고객은 이 버전으로 업데이트해 확인합니다.",
          "<b>해결됐어요</b>: 고객이 누르면 티켓이 종료됩니다.",
          "<b>아직 해결되지 않았어요</b>: 남은 문제를 적어 다시 처리를 요청합니다. 답이 없으면 정해진 기간 뒤 자동으로 종료될 수 있습니다.",
        ] },
      ],
      [
        { img: "p6-list", wide: true, title: "고객 포털의 내 티켓", pts: [
          "<b>요청 등록</b>: 출시 뒤 새로 생긴 문제는 여기서 접수합니다. 공개 양식, 사이트 문의 창, 지원 메일로도 들어옵니다.",
          "<b>해결됨</b>: 해결 안내를 받은 티켓입니다. 고객 확인을 기다립니다.",
          "<b>처리 중</b>: 아직 고치는 중인 티켓입니다. 개발, QA, 배포가 진행돼도 고객에게는 이렇게 보입니다.",
        ] },
      ],
    ],
    after: [
      "담당자는 티켓의 <b>해결</b>을 눌러 해결 안내(공개 답변)와 <b>반영 버전</b>을 적고 <b>해결로 바꾸기</b>를 누릅니다.",
      "주기의 티켓이 모두 종료되면 주기 단계가 <b>완료 가능</b>이 되고, 프로젝트 담당자가 <b>주기 완료</b>를 눌러 다음 주기를 엽니다.",
      "새 버그 문의는 분류에서 같은 프로젝트와 다음 주기로 넣고 3번 수정부터 다시 진행합니다.",
    ],
    done: "고객 티켓이 ‘종료’가 되고, 주기 기록에 무엇을 언제 내보냈고 누구에게 알렸는지 남습니다.",
    warn: "QA 통과와 운영 반영 확인이 없으면 코드 변경 티켓은 해결로 바꿀 수 없습니다. 해결 안내는 고객에게 그대로 보이므로 내부 용어 없이 적습니다.",
  },
];

const css = `
@page{size:A4;margin:0}
:root{--strong:var(--ink-strong);--soft:var(--paper-2);--number-bg:light-dark(#121212,#355582)}
*{box-sizing:border-box}
html,body{margin:0}
body{background:var(--bg);color:var(--ink);font-family:var(--font);font-size:9.6pt;line-height:1.55;word-break:keep-all;-webkit-font-smoothing:antialiased;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bar{max-width:210mm;margin:0 auto;padding:14px 4px;display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--muted)}
.bar a{color:var(--brand-ink);font-weight:600;text-decoration:none}
.bar button{font:inherit;font-weight:600;border:1px solid var(--line);background:var(--paper);color:var(--ink);border-radius:6px;min-height:44px;padding:6px 12px;cursor:pointer}
.sheet{width:100%;max-width:210mm;margin:0 auto 18px;background:var(--paper);padding:13mm 13mm 11mm;box-shadow:var(--shadow);display:flex;flex-direction:column}
a:focus-visible,button:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
h1,h2,h3,p{margin:0}
.brand{font-weight:800;letter-spacing:-.02em;font-size:11pt;color:var(--strong)}
.brand span{color:var(--brand)}
.head{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid var(--strong);padding-bottom:3mm}
.head small{color:var(--muted);font-size:8.5pt}
h1{font-size:23pt;line-height:1.18;letter-spacing:-.03em;color:var(--strong);margin-top:5mm}
h1 em{font-style:normal;color:var(--brand-ink)}
.sub{font-size:11pt;color:var(--ink);margin-top:3mm;max-width:160mm}
h2{font-size:12.5pt;color:var(--strong);letter-spacing:-.01em;margin:0 0 2.5mm}
.answer{margin-top:5mm;display:grid;grid-template-columns:30mm 1fr;gap:5mm;align-items:start;background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:3.2mm 5mm}
.answer .yes{font-size:20pt;font-weight:800;color:var(--green);line-height:1.1}
.answer .yes small{display:block;font-size:8.5pt;color:var(--muted);font-weight:600;margin-top:1mm}
.answer ol{margin:0;padding-left:4.5mm}
.answer li{margin:.6mm 0}
.flow{margin-top:5mm}
.tiles{display:grid;grid-template-columns:repeat(6,1fr);gap:3mm;position:relative}
.tile{border:1px solid var(--line);border-radius:6px;padding:3mm 2.6mm 3mm;background:var(--paper);position:relative;min-height:24mm}
.tile .no{display:inline-flex;width:6.2mm;height:6.2mm;border-radius:50%;background:var(--number-bg);color:#fff;font-weight:800;font-size:9pt;align-items:center;justify-content:center}
.tile b{display:block;font-size:10.5pt;color:var(--strong);margin-top:1.6mm}
.tile p{font-size:8.3pt;color:var(--muted);line-height:1.4;margin-top:.8mm}
.tile.gh{background:var(--soft)}
.tile.loop{border-color:var(--brand);box-shadow:inset 0 0 0 1px var(--brand)}
.tiles .tile:not(:last-child)::after{content:"";position:absolute;right:-2.6mm;top:50%;width:2.2mm;height:2.2mm;border-top:1.5px solid var(--strong);border-right:1.5px solid var(--strong);transform:translate(0,-50%) rotate(45deg)}
.loopline{display:block;width:100%;height:auto;margin-top:.5mm}
.loop-note{display:none}
.legend{display:flex;gap:6mm;font-size:8.3pt;color:var(--muted);margin-top:1mm}
.legend i{display:inline-block;width:3.2mm;height:3.2mm;border-radius:2px;vertical-align:-.5mm;margin-right:1.4mm;border:1px solid var(--line)}
.legend .g{background:var(--soft)}
.legend .l{background:var(--brand-soft);border-color:var(--brand)}
.split{margin-top:4mm;display:grid;grid-template-columns:1fr 1fr;gap:4mm}
.box{border:1px solid var(--line);border-radius:6px;padding:3mm 4.5mm}
.box h2{font-size:10.5pt;color:var(--strong);margin-bottom:1.5mm}
.box ul{margin:0;padding-left:4.2mm}
.box li{margin:.5mm 0}
.box.un h2::before,.box.gh h2::before{content:"";display:inline-block;width:2.6mm;height:2.6mm;border-radius:1px;margin-right:2mm;vertical-align:.2mm}
.box.un h2::before{background:var(--brand)}
.box.gh h2::before{background:var(--strong)}
figure{margin:5mm 0 0}
figure img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:6px}
figcaption{font-size:8.3pt;color:var(--muted);margin-top:1.5mm}
.foot{margin-top:auto;padding-top:3mm;border-top:1px solid var(--line);display:flex;justify-content:space-between;font-size:8pt;color:var(--muted)}
.steps{display:grid;grid-template-columns:1fr 1fr;gap:3.2mm;margin-top:4mm}
.step{border:1px solid var(--line);border-radius:6px;padding:3.2mm 4mm;display:flex;flex-direction:column}
.step header{display:flex;align-items:center;gap:2.4mm;margin-bottom:1.4mm}
.step header .no{display:inline-flex;flex:none;width:6.6mm;height:6.6mm;border-radius:50%;background:var(--number-bg);color:#fff;font-weight:800;font-size:9.5pt;align-items:center;justify-content:center}
.step header b{font-size:11.5pt;color:var(--strong)}
.step header .who{margin-left:auto;font-size:8pt;color:var(--muted)}
.step ul{margin:0;padding-left:4.2mm;font-size:8.9pt;line-height:1.5}
.step li{margin:.4mm 0}
.step .done{margin-top:auto;padding:1.6mm 2.4mm;background:var(--green-soft);border-radius:4px;font-size:8.4pt;color:var(--green)}
.step .done::before{content:"다 됐다는 표시  ";font-weight:700}
.step ul + .done{margin-top:1.8mm}
.step.s6{border-color:var(--brand)}
.prep{margin-top:4mm;display:grid;grid-template-columns:repeat(3,1fr);gap:3.2mm}
.prep .box{padding:3mm 3.6mm;font-size:8.8pt}
.prep .box b{display:block;font-size:9.8pt;color:var(--strong);margin-bottom:.8mm}
.note{margin-top:3.2mm;font-size:8.6pt;color:var(--ink);background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:2.6mm 4mm}

.dhead{display:flex;align-items:center;gap:3.2mm;margin-top:4mm}
.dhead .no{display:inline-flex;flex:none;width:11mm;height:11mm;border-radius:50%;background:var(--number-bg);color:#fff;font-weight:800;font-size:15pt;align-items:center;justify-content:center}
.dhead h2{margin:0;font-size:19pt;line-height:1.18;letter-spacing:-.03em}
.dhead .who{margin-left:auto;font-size:8.6pt;color:var(--muted);border:1px solid var(--line);border-radius:99px;padding:1mm 3mm}
.goal{margin-top:2.4mm;font-size:10pt;color:var(--ink)}
.where{margin-top:1.6mm;font-size:8.6pt;color:var(--muted)}
.where::before{content:"어디서 ";font-weight:700;color:var(--brand-ink)}
.row{display:grid;grid-template-columns:1fr 1fr;gap:4mm;margin-top:3.6mm;align-items:start}
.row.one{grid-template-columns:1fr}
.fig{margin:0}
.fig a{display:block}
.fig img{display:block;width:auto;height:auto;max-width:100%;max-height:var(--mh,82mm);border:1px solid var(--line);border-radius:4px}
.fig.wide{--mh:66mm}
.fig h3,.tip h3{font-size:9.6pt;color:var(--strong);margin:0 0 1.4mm}
.pts{list-style:none;margin:1.6mm 0 0;padding:0;font-size:8.4pt;line-height:1.45}
.pts li{display:flex;gap:1.8mm;margin:.7mm 0}
.pts li i{flex:none;font-style:normal;width:4.4mm;height:4.4mm;border-radius:50%;background:light-dark(#b83a00,#355582);color:#fff;font-weight:700;font-size:7.4pt;display:inline-flex;align-items:center;justify-content:center;margin-top:.3mm}
.fig.wide .pts{columns:2;column-gap:5mm}
.fig.wide .pts li{break-inside:avoid}
.tip{background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:3mm 3.6mm}
.tip ol{margin:0;padding-left:4.4mm;font-size:8.5pt;line-height:1.5}
.tip li{margin:.6mm 0}
.after{margin-top:3.6mm}
.after h3{font-size:12.5pt;color:var(--strong);letter-spacing:-.01em;margin:0 0 2.5mm}
.after ol{margin:1mm 0 0;padding-left:4.6mm;font-size:8.8pt}
.ends{margin-top:3.6mm;display:grid;grid-template-columns:1fr 1fr;gap:3.2mm}
.ends p{border-radius:6px;padding:2.4mm 3.4mm;font-size:8.5pt;line-height:1.5}
.ends .ok{background:var(--green-soft);color:var(--green)}
.ends .ok::before{content:"다 됐다는 표시";display:block;font-weight:800;margin-bottom:.6mm}
.ends .no{background:var(--warn-soft);color:var(--warn-ink)}
.ends .no::before{content:"주의";display:block;font-weight:800;margin-bottom:.6mm;color:var(--warn-ink)}
.stepnav{display:flex;gap:1.4mm;margin-left:3mm}
.stepnav span{width:5mm;height:1.4mm;border-radius:1mm;background:var(--line)}
.stepnav span.on{background:var(--brand)}
@media print{
  :root{
    --ink:#23231c;--strong:#121212;--muted:#5f5e58;--line:#d9d8d2;--paper:#fff;--soft:#f7f7f4;
    --brand:#f54e00;--brand-ink:#b83a00;--brand-soft:#fff1ea;--green:#1a7f37;--green-soft:#eaf7ee;
  }
  body{background:var(--paper)}
  .bar{display:none}
  .sheet{min-height:297mm;margin:0;box-shadow:none;break-after:page}
  .sheet:first-child .flow,.sheet:first-child figure{margin-top:3mm}
  .sheet:last-child{break-after:auto}
}
@media screen{
  body{overflow-wrap:anywhere}
  .bar{padding-inline:16px;gap:8px 16px;flex-wrap:wrap}
  .tile p,.legend,figcaption,.foot,.step header .who,.dhead .who,.where,.pts,.tip ol,.step ul,.step .done,.prep .box,.note,.ends p,.after ol{font-size:.875rem}
  .pts li i{width:1.6rem;height:1.6rem;font-size:.875rem}
  .loopline text{font-size:12px}
  .foot{margin-top:1.25rem;gap:.5rem 1rem;flex-wrap:wrap}
}
@media screen and (max-width:820px){
  body{font-size:1rem;overflow-wrap:anywhere}
  .bar{padding:12px 16px;gap:8px 16px;flex-wrap:wrap}
  .sheet{padding:clamp(14px,4vw,28px);box-shadow:none}
  h1{font-size:clamp(1.5rem,4vw,2rem)}
  .tiles{grid-template-columns:repeat(3,minmax(0,1fr))}
  .tiles .tile::after,.loopline{display:none}
  .loop-note{display:block;margin-top:.75rem;font-size:.875rem;color:var(--brand-ink)}
  .legend,.foot,.dhead{flex-wrap:wrap;gap:.5rem 1rem}
  .fig img{max-height:none;height:auto}
  .fig.wide .pts{columns:auto}
  .tile p,.fig h3,.tip h3,.pts,.tip ol,.step ul,.step .done,.where,.after ol,.ends p,.prep .box,.note{font-size:.9375rem}
}
@media screen and (max-width:560px){
  .answer,.split,.steps,.prep,.row,.ends{grid-template-columns:minmax(0,1fr)}
  .tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
  .dhead .who{margin-left:0}
}
`;


const TOTAL = 2 + DETAIL.length;

function detailSheet(d) {
  const fig = (f) =>
    f.text
      ? `<div class="tip"><h3>${f.title}</h3><ol>${f.body.map((b) => `<li>${b}</li>`).join("")}</ol></div>`
      : `<figure class="fig${f.wide ? " wide" : ""}"${f.mh ? ` style="--mh:${f.mh}mm"` : ""}><h3>${f.title}</h3><a href="images/pamphlet/${f.img}.jpg" target="_blank" rel="noopener"><img src="images/pamphlet/${f.img}.jpg" ${jpegSize(`pamphlet/${f.img}.jpg`)} alt="${f.title}"></a>
<ol class="pts">${f.pts.map((t, i) => `<li><i>${i + 1}</i><span>${t}</span></li>`).join("")}</ol></figure>`;
  const nav = DETAIL.map((x) => `<span${x.n === d.n ? ' class="on"' : ""}></span>`).join("");
  return `<section class="sheet" aria-label="${d.n}. ${d.name}">
  <div class="head"><span class="brand">un<span>knot</span></span><small style="display:flex;align-items:center">${d.n}단계 / 6<span class="stepnav">${nav}</span></small></div>
  <div class="dhead"><span class="no">${d.n}</span><h2>${d.name}</h2><span class="who">${d.who}</span></div>
  <p class="goal">${d.goal}</p>
  <p class="where">${d.where}</p>
  ${d.rows.map((r) => `<div class="row${r.length === 1 ? " one" : ""}">${r.map(fig).join("")}</div>`).join("\n  ")}
  ${d.after ? `<div class="after"><h3>담당자가 마무리하는 일</h3><ol>${d.after.map((a) => `<li>${a}</li>`).join("")}</ol></div>` : ""}
  <div class="ends"><p class="ok">${d.done}</p><p class="no">${d.warn}</p></div>
  <div class="foot"><span>${d.n < 6 ? `다음: ${d.n + 1}. ${DETAIL[d.n].name}` : "출시 뒤 새 버그 문의는 3. 수정으로 다시 이어집니다"}</span><span>unknot 사용 안내서 · ${d.n + 2}/${TOTAL}</span></div>
</section>`;
}

export function pamphletPage() {
  const tile = (f) =>
    `<div class="tile${f.where === "both" ? " gh" : ""}${f.n === 6 ? " loop" : ""}"><span class="no">${f.n}</span><b>${f.name}</b><p>${f.line}</p></div>`;
  const step = (s) => `<article class="step s${s.n}"><header><span class="no">${s.n}</span><b>${s.name}</b><span class="who">${s.who}</span></header>
<ul>${s.do.map((d) => `<li>${d}</li>`).join("")}</ul>
<p class="done">${s.done}</p></article>`;

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>앱 출시 흐름 팸플릿 · unknot 사용 안내서</title>
${themeHead()}
<style>${css}</style>
</head>
<body>
<header class="bar"><a href="launch.html">← 도입하고 활용하기로</a><span>A4 ${TOTAL}쪽 · 1~2쪽은 요약, 3쪽부터 단계별 화면 설명</span></header>
<main>

<section class="sheet" aria-label="표지">
  <div class="head"><span class="brand">un<span>knot</span></span><small>앱 출시 흐름 안내</small></div>
  <h1>프로젝트 등록부터 고객 문의까지,<br><em>앱 출시를 한 기록으로</em> 잇습니다</h1>
  <p class="sub">개발팀은 GitHub에서, 지원팀은 unknot에서 일합니다. unknot은 두 곳의 진행을 한 프로젝트에 모아, 무엇이 언제 고쳐지고 배포되어 고객에게 안내됐는지 보여 줍니다.</p>

  <div class="answer">
    <p class="yes">정리됩니다<small>여섯 단계 모두 화면이 있습니다</small></p>
    <div><p>프로젝트 등록 → 개발 → 수정 → 테스트 → 배포 → 고객 문의 흐름을 unknot의 프로젝트와 티켓으로 따라갈 수 있습니다. 두 가지만 알아 두세요.</p>
    <ol><li><b>테스트와 배포는 GitHub에서 실행합니다.</b> unknot은 그 결과를 받아 기록하고, 사람이 확인한 결과(QA, 운영 반영)를 남깁니다.</li>
    <li><b>고객 문의는 끝이 아니라 다음 수정의 시작입니다.</b> 출시 뒤 들어온 버그 문의는 3번 수정으로 다시 이어집니다.</li></ol></div>
  </div>

  <div class="flow">
    <h2>한눈에 보는 여섯 단계</h2>
    <div class="tiles">${FLOW.map(tile).join("")}</div>
    <svg class="loopline" viewBox="0 0 600 46" role="img" aria-label="6번 고객 문의에서 3번 수정으로 되돌아가는 화살표">
      <defs><marker id="ah" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--brand)"/></marker></defs>
      <path d="M550 2 V30 Q550 36 544 36 H256 Q250 36 250 30 V8" fill="none" stroke="var(--brand)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#ah)"/>
      <text x="400" y="27" text-anchor="middle" font-size="10" fill="#b83a00" font-weight="700">출시 뒤 새 버그 문의 → 다시 수정으로</text>
    </svg>
    <p class="loop-note">출시 뒤 새 버그 문의는 3단계 수정으로 다시 이어집니다.</p>
    <div class="legend"><span><i></i>unknot에서 진행</span><span><i class="g"></i>GitHub와 함께 진행 (아래 회색 띠)</span><span><i class="l"></i>다음 순환의 출발점</span></div>
  </div>

  <div class="split">
    <div class="box un"><h2>unknot에서 하는 일</h2><ul>
      <li>프로젝트, 작업, 주기(출시 묶음)를 관리합니다.</li>
      <li>고객 문의를 티켓으로 받아 분류하고 개발로 넘깁니다.</li>
      <li>QA 결과와 운영 배포 확인을 기록합니다.</li>
      <li>고객에게 해결을 알리고 확인을 받습니다.</li></ul></div>
    <div class="box gh"><h2>GitHub에서 하는 일</h2><ul>
      <li>개발자가 이슈와 PR로 코드를 고칩니다.</li>
      <li>PR마다 자동 빌드·테스트를 돌립니다.</li>
      <li>배포를 실행합니다. 결과는 unknot에 자동으로 기록됩니다.</li>
      <li>이슈를 닫으면 unknot의 작업도 완료됩니다.</li></ul></div>
  </div>

  <figure><img src="images/pamphlet-cycle.jpg" ${jpegSize("pamphlet-cycle.jpg")} alt="프로젝트 화면의 주기 단계: 계획, 개발, QA, 운영 반영, 고객 안내, 완료 가능">
  <figcaption>실제 프로젝트 화면의 주기 단계. 계획 → 개발 → QA → 운영 반영 → 고객 안내 → 완료 가능 순서이고, 계획에서 개발로 넘길 때만 <b>개발 범위 확정</b>을 직접 누릅니다. 나머지는 조건이 채워지면 저절로 넘어갑니다.</figcaption></figure>

  <div class="foot"><span>다음 쪽: 단계별로 누가, 무엇을, 어디서</span><span>unknot 사용 안내서 · 1/${TOTAL}</span></div>
</section>

<section class="sheet" aria-label="요약">
  <div class="head"><span class="brand">un<span>knot</span></span><small>단계별로 누가, 무엇을, 어디서</small></div>
  <div class="steps">${STEPS.map(step).join("")}</div>

  <h2 style="margin-top:5mm">시작하기 전에 준비할 것</h2>
  <div class="prep">
    <div class="box"><b>GitHub 연결</b>관리자가 운영 설정 → GitHub 탭에서 GitHub App을 연결하고, 쓸 저장소의 사용을 허용합니다.</div>
    <div class="box"><b>사람과 역할</b>프로젝트 담당자와 구성원을 정합니다. 담당자는 설정과 주기 완료까지, 구성원은 작업·티켓 연결과 단계 변경을 합니다.</div>
    <div class="box"><b>고객 접수 창구</b>포털, 공개 양식, 지원 메일, 사이트 문의 창(위젯) 중 쓸 것을 켜 둡니다. 출시 뒤 문의가 여기로 들어옵니다.</div>
  </div>
  <p class="note"><b>고객이 보는 것</b> · 고객에게는 개발 기록(이슈, PR, 배포 이력)이 보이지 않습니다. 고객은 티켓 상태, 담당자의 공개 답변, 담당자가 적은 반영 버전만 보므로, PR이 병합돼도 QA와 운영 배포 확인을 마치고 해결 안내를 보내기 전까지는 ‘처리 중’으로 보입니다.</p>

  <div class="foot"><span>3쪽부터: 단계마다 실제 화면과 번호별 설명</span><span>unknot 사용 안내서 · 2/${TOTAL}</span></div>
</section>

${DETAIL.map(detailSheet).join("\n\n")}

</main>
<footer class="bar"><button type="button" id="print">인쇄하기</button></footer>
<script src="assets/pamphlet.js"></script>
</body>
</html>
`;
}
