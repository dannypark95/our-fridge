# 우리집 냉장고

부부 둘이 쓰는 집안 관리 사이트. 세 가지를 한 앱에서 한다: 살림(장보기, 냉장고와 유통기한, 생필품, 레시피), 계획(달력, 할 일), 돈(가계부). 사용자와는 한국어로 대화한다.

- 화면: docs/ (빌드 없는 정적 파일, GitHub Pages가 main 브랜치의 /docs를 배포)
- 백엔드: Supabase (Postgres, Auth, 행 단위 접근 규칙). 브라우저가 REST로 직접 호출한다
- 로그인: Supabase 계정 하나를 둘이 같이 쓰고, 화면에서는 비밀번호만 입력한다

## 지금 상태

배포됨: https://dannypark95.github.io/our-fridge/

- 저장소: https://github.com/dannypark95/our-fridge (공개). main에 push하면 1~2분 뒤 반영된다
- Supabase 프로젝트: our-fridge (ref bkxhchsdanjsgjheepak, Seoul). SQL은 `npx supabase db query --remote=bkxhchsdanjsgjheepak -f 파일`로 실행한다
- 공용 계정 이메일은 누구도 소유할 수 없는 example.com 주소다. 비밀번호를 잊으면 메일 재설정이 안 되므로 대시보드 Users에서 바꾼다

아래 "첫 배포"는 다시 세울 때를 위한 기록이다.

## 첫 배포

각 단계가 끝나면 결과를 확인하고 다음으로 간다. "사용자"라고 적힌 단계는 대신 하지 말고 안내한 뒤 기다린다.

1. 사전 확인: git --version, gh --version, gh auth status. gh가 없으면 winget install GitHub.cli를 안내한다. 로그인은 사용자가 gh auth login으로 직접 한다.
2. 사용자: supabase.com에서 새 프로젝트를 만든다. 지역은 Seoul(ap-northeast-2).
3. 사용자: Supabase SQL Editor에서 supabase/1-schema.sql, supabase/2-seed.sql을 차례로 실행한다.
4. 사용자: Authentication > Users > Add user로 공용 계정을 만든다. Auto Confirm을 켜고, 12자 이상의 긴 비밀번호를 쓴다. 비밀번호를 채팅이나 파일에 적지 않게 한다.
5. 사용자: Authentication 설정에서 새 사용자 가입(Allow new users to sign up)을 끈다.
6. 사용자: supabase/3-member.sql의 이메일을 바꿔 SQL Editor에서 실행한다. "1 row"가 추가되어야 한다.
7. 사용자에게 Project URL, publishable(anon) 키, 공용 계정 이메일을 받아 docs/config.js에 넣는다. service_role이나 sb_secret_ 키를 받으면 쓰지 말고 폐기하라고 알린다.
8. 로컬 확인: npx serve docs로 열어 로그인과 항목 추가, 삭제를 확인한다.
9. git init -b main 후 git add .을 하고, git status에 2-seed.sql과 3-member.sql이 없는지 확인한 뒤 커밋한다.
10. 무료 요금제의 GitHub Pages는 공개 저장소가 필요하다. 코드와 config.js(공용 계정 이메일 포함)가 공개된다고 알리고 동의를 받은 뒤 gh repo create our-fridge --public --source . --push
11. Pages 켜기: gh api -X POST "repos/{owner}/{repo}/pages" -f "source[branch]=main" -f "source[path]=/docs"
12. 주소 확인: gh api "repos/{owner}/{repo}/pages" --jq .html_url. 열릴 때까지 1~2분 걸릴 수 있다. 휴대폰 두 대로 로그인해 한쪽 변경이 5초쯤 뒤 다른 쪽에 보이는지 확인한다. 두 휴대폰 모두 "홈 화면에 추가"를 해 둔다.

## 보안 규칙

- 저장소는 공개다. 재고 목록, 비밀번호, service_role 키, 가족의 개인정보를 커밋하지 않는다
- publishable 키는 공개되어도 된다. 데이터를 지키는 것은 1-schema.sql의 RLS와 members 테이블이므로 RLS를 끄거나 anon에 권한을 주지 않는다
- 사용자가 입력한 값은 HTML에 넣기 전에 반드시 esc()를 거친다
- 외부 주소를 새로 부르면 docs/index.html의 Content-Security-Policy도 함께 고친다. CSP가 인라인 스타일을 막으므로 HTML 문자열에 style 속성을 쓰지 않는다

## 데이터

docs(kind, id, data jsonb, updated) 테이블 하나.

| kind | data |
| --- | --- |
| stock | name, qty, place(냉장·냉동·실온), exp(YYYY-MM-DD 또는 빈칸), memo |
| shop | name, kind(food·supply), done, at |
| supply | name, st(ok·low·none), memo |
| recipes | title, cat, min, base(인분), ing(한 줄에 이름 \| 양), steps(한 줄에 한 단계), fav |
| cal | title, date(YYYY-MM-DD), time(HH:MM 또는 빈칸), who, place(말로 부르는 이름 그대로. 좌표나 집 주소는 넣지 않는다), memo |
| money | type(out·in), amt(원, 숫자), memo, cat, date, pot(pot의 id), who, at |
| pot | name, limit(정해진 금액, 없으면 빈칸) |
| todo | title, who(가족 이름 또는 같이. "누구나"는 헷갈린다는 사용자 의견으로 없앴다), due(YYYY-MM-DD 또는 빈칸), cat, done, at |
| rule | name, amt, day(매달 며칠), type(out·in), pot. 눌러서 적으면 money에 rule(id)이 남는다 |
| fam | name, face(프로필 그림 이름: tomato·egg·tofu·peach·broccoli·bread·berry·lemon) |

같은 항목을 동시에 고치면 나중에 저장한 쪽이 남는다. 변경은 docs_rev()를 5초마다 불러 확인한다.

오프라인: docs/sw.js가 화면 파일을 담아 두고(연결되면 항상 새 파일 먼저, 브라우저 저장본을 건너뛰어 index.html과 app.js가 서로 다른 버전으로 섞이지 않게 한다), 마지막으로 본 내용(fridge.db)과 아직 못 올린 변경(fridge.q)은 localStorage에 둔다. 로그아웃하면 지운다. 올리지 못한 변경이 남아 있는 동안에는 서버 내용으로 덮지 않는다.

## 알림

- 휴대폰마다 설정 화면에서 한 번 켠다. 아이폰은 홈 화면에 추가한 앱에서만 된다
- 보내는 것은 두 가지뿐이다: 매일 아침 8시(한국 시간)에 챙길 것이 있을 때 한 줄, 상대가 장보기에 담았을 때(10초 모아서 한 번, 그 전에 앱을 닫으면 바로). 가계부 입력이나 냉장고 변경은 알리지 않는다
- 구성: docs/sw.js(받아서 띄움), public.push_subs(휴대폰 목록, supabase/4-push.sql), supabase/functions/notify(보냄), pg_cron 예약 fridge-morning(아침에 함수 호출)
- 예약과 함수는 2026-12-27에 올렸다. CRON_SECRET은 Supabase secrets와 cron.job의 예약 문장 안에만 있고 다른 곳에 사본이 없다. 바꾸려면 새 값을 만들어 두 곳을 함께 고친다
- 비밀 값 VAPID_PRIVATE, CRON_SECRET은 Supabase secrets에만 둔다. 채팅, 파일, 저장소에 적지 않는다. docs/config.js의 vapid는 공개 키라 공개되어도 된다
- 함수는 `npx supabase functions deploy notify --no-verify-jwt --use-api --remote=bkxhchsdanjsgjheepak`로 올린다. JWT 검사를 끈 대신 함수 안에서 예약 비밀 값 또는 로그인한 가족인지 직접 확인한다

## 제품 결정

- 가계부는 2026-12-27에 사용자가 넣기로 했다(처음에는 돈을 다루지 않기로 했었다). 손으로 한 줄 입력("점심 12000")이 기본이다
  - 금액, 분류, 메모만 저장한다. 계좌번호, 카드번호, 금융 계정 비밀번호는 저장하지 않는다
  - 토스·은행 자동 연동은 하지 않는다. 개인에게 열린 API가 없고 로그인을 흉내 내는 방식은 쓰지 않는다. 대신 내려받은 CSV를 올리면 날짜, 금액, 내용만 읽어 넣는다(parseBank). 실제 토스 파일로는 아직 확인하지 못했다. 엑셀(xlsx)은 읽지 못한다
  - pot에 정해진 금액이 있으면(복지카드) 전체 기간의 남은 돈을, 없으면(월급) 그 달에 들어온 돈과 나간 돈을 보여 준다
  - 물건마다 가격은 받지 않는다. "산 것 정리하기"에서 합계를 한 번 받아 가계부에 장보기로 넣는다
  - 최저가는 앱 안에서 조회하지 않고, 장보기 항목에서 쿠팡·네이버 검색 화면을 여는 링크만 둔다. 네이버 쇼핑(search.shopping.naver.com)은 밖에서 들어오는 링크를 막아서 쓰지 않는다. 이름이 그 사이트로 넘어가는 것은 사용자가 눌렀을 때뿐이다
  - 누가 썼는지는 휴대폰마다 정한 이름(localStorage의 fridge.me)으로 남긴다. 이름과 프로필 그림은 fam에 같이 저장해 두 휴대폰에서 똑같이 보인다. 프로필 그림도 app.js에 직접 그린 SVG다
- 빌드 도구나 프레임워크를 들이지 않는다. 필요해지면 먼저 묻는다
- 휴대폰 화면(390px)이 기준이다. 쓰는 사람은 둘 다 최신 아이폰이고 홈 화면에 추가한 앱으로 연다(사용자가 2026-12-27에 알려 줌). 그래서 아이폰 Safari 엔진의 동작이 기준이다: 키보드가 화면을 덮는 방식, 빈 날짜·시간 칸, 아래 안전 영역, 홈 화면 앱에서만 되는 알림. PC 브라우저로 찍은 화면만으로는 이 부분을 확인할 수 없다
- 아래 탭은 다섯 개: 오늘, 살림(살 것·냉장고·생필품·레시피), 계획(달력·할 일), 가계부, 우리집(설정). 탭을 더 늘리지 않고 탭 안에서 나눈다
  - 옆으로 밀면 위쪽 큰 글자로 나뉜 옆 화면으로 간다(살림 네 개, 계획 두 개). 달이 넘어가는 것은 달력 그림 위에서 밀 때와, 옆 화면이 없는 가계부뿐이다
  - 열면 항상 "오늘"에서 시작한다. 지금 챙길 것만 보여 주고, 누르면 해당 화면으로 간다
  - 설정(이 휴대폰 이름, 알림, 색, 로그아웃)은 "우리집" 탭에 있다. 가족 이름 관리도 여기에 넣을 예정이다
  - 탭 그림은 docs/index.html에 직접 그린 SVG다. 기본 이모지나 아이콘 묶음을 쓰지 않는다
  - 아래 탭은 사용자가 당근 앱처럼 떠 있는 캡슐 모양을 골랐다. "알약 모양을 쓰지 않는다"의 유일한 예외다
- 일주일 쓰고 마는 것이 가장 큰 걱정이다. 적는 수고를 줄이는 쪽으로 결정한다
  - 추가는 어느 화면에서든 오른쪽 아래에 떠 있는 "+" 버튼 하나로 한다(사용자가 당근 앱의 글쓰기 버튼을 골랐다, 2026-12-27). 화면 위쪽에 입력칸을 두지 않는다. "오늘"에서는 무엇을 적을지 먼저 고른다
  - 살 것·냉장고·생필품은 창을 닫지 않고 이어서 담는다. 창 안에 전에 넣은 것과 기본 목록(app.js의 FOODS, SUPPLIES) 후보가 뜨고, 누르면 바로 담긴다. 기본 목록의 식품은 보관 장소와 어림 유통기한이 자동으로 잡힌다
  - 할 일, 일정, 가계부는 창에서 담당자·기한·분류까지 한 번에 적는다
  - 화면끼리 이어진다: 생필품을 "조금 남음"이나 "없음"으로 바꾸면 장보기에 담기고, 장보기에서 "산 것 정리하기"를 누르면 식품은 냉장고로, 생필품은 "넉넉함"으로 돌아간다. 레시피는 집에 없는 재료를 장보기에 담는다
  - "오늘" 화면, 제목, 아래 탭의 숫자가 지금 챙길 것을 알려 준다(빨리 먹을 것, 살 것, 떨어져 가는 것, 오늘 일정)
  - 로그인은 유지되고, 홈 화면에 추가해 앱처럼 연다

## 디자인

AI가 만든 티가 나지 않게 한다.

- 쓰지 않는 것: 알약 모양 태그, 남용한 기울임, Instrument Serif, 좁힌 자간, 지나치게 세밀한 UI와 도표, 구분선 남용, 여러 단계의 옅은 색과 투명도, 테두리 두른 상자(테두리 없는 밝은 면은 쓴다), 장황하거나 반복되는 문구, 코드풍 경로 표시, 섹션 번호, 제목 위 작은 문구, 디더링, ASCII 그림, 스쿼클, 고정폭 글꼴 남용, 대문자 부제목, 그라데이션 배경, 제목 끝 마침표
- 글자만 많아 보인다는 사용자 의견(2026-12-27)으로 묶음을 나눴다: 화면 바탕(--page) 위에 테두리 없는 밝은 면(.card, 목록, 달력)을 올리고, "오늘"의 각 묶음 머리에는 직접 그린 그림을 붙인다
- 색은 강조색, 화면 바탕, 면, 글자색에 입력칸용 한 가지. 기본은 토마토 빨강, 흰색, 먹색이다. 테마(토마토, 시금치, 고등어, 가지, 단호박, 김)는 이 네 자리의 값만 바꾸고 휴대폰마다 따로 고른다(localStorage, docs/theme.js). 옅은 글자는 --soft 한 단계만 쓴다. 글꼴은 Pretendard 하나만 쓰고 굵기로 제목과 본문을 나눈다(2026-12-27에 사용자가 Do Hyeon 제목보다 깔끔한 쪽을 골랐다). jsDelivr에서 불러오므로 CSP에 cdn.jsdelivr.net이 들어 있다
- 사용자가 준 참고 화면(가족 앱의 홈, 할 일, 달력)에서는 기능과 구성만 가져왔다: 오늘 요약, 이번 주 줄, 담당자가 있는 할 일. 알약 태그와 테두리 카드 같은 겉모습은 위 목록과 어긋나서 가져오지 않았다
- 상태는 글자 대신 직접 그린 그림으로 보여 준다(생필품의 통에 남은 양)
- 화면 위쪽의 선택 글자는 한 줄을 넘기지 않는다. 달 이동은 제목 옆 화살표와 밀기, 이번 달로 돌아가기는 제목 누르기, 수입은 금액 앞에 +, 할 일 담당자는 적은 뒤 눌러서 고른다
- 체크, 지우기, 정리, 정해진 것 적기는 묻지 않고 바로 하고, 아래 알림(toast)에 "되돌리기"를 5초 띄운다(undoable)
- 맨 위에서 아래로 당기면 화면을 다시 불러온다(새 내용과 새 버전). 홈 화면 앱에는 새로 고침 버튼이 없기 때문이다
- 시간은 5분 단위로 시와 분을 따로 고른다(사용자 요청). 휴대폰 기본 시간 칸은 쓰지 않는다
- 들어간 전환: 토글 찌그러짐(체크, 생필품 상태), 길게 눌러 삭제, 자석 버튼(마우스만), 탭 이동, 스켈레톤에서 내용으로, 버튼 안 진행 표시, 누른 자리에서 열리는 창, 펼쳐지는 검색, 물처럼 차는 하트
- 속도 기울임은 목록 읽기를 방해해서 일부러 뺐다
- prefers-reduced-motion에서는 움직임을 끈다
