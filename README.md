# MATEAT Recipe Collector

네이버 블로그 원문을 수집하고 AI로 레시피를 구조화하여 Supabase PostgreSQL에 저장하는 수집 도구입니다. 서버 작업 큐가 실행되므로 브라우저를 닫아도 작업은 이어집니다.

## 포함된 기능

- 명단·작성일 범위·블로거별 상한을 지정한 수집, 중단·재개, 담당자 현황
- 원문 저장과 AI 추출 분리, 원문 1개·AI 최대 2개 병렬 처리
- 맛집·제품 후기 필터, 광고·AI 공개 문구의 근거와 확인 범위 기록
- 재료·조리 단계·도구·대체재 추출, 조리와 후숙·보관 메모 구분
- 원문 근거·충돌 검사, 불확실성·추출 모델·프롬프트 버전 보존
- 진행 현황, 오류 상세, 작업 로그 다운로드, 선택적 수동 검토
- Supabase 로그인, 허용 이메일, 활성 수집 담당자 확인

## 구조

```mermaid
flowchart LR
  UI[수집 화면] --> API[Node.js 서버]
  API --> AUTH[Supabase Auth]
  API --> QUEUE[PostgreSQL 작업 큐]
  QUEUE --> RAW[목록·원문 수집 1개]
  RAW --> FILTER[직접 조리 후보 검사]
  FILTER --> AI[MiWork AI 최대 2개]
  AI --> CHECK[형식·근거·충돌 검사]
  CHECK --> DB[원문·레시피·불확실성 저장]
```

`miwork/store.mjs`는 큐와 트랜잭션, `processor.mjs`는 실행 흐름, `source.mjs`와 `scripts/parse-post.py`는 수집, `model.mjs`와 `contract.mjs`는 AI 호출·출력 계약을 담당합니다. `src/content-filter.js`, `miwork/recipe-evidence.mjs`, `cooking-context.mjs`는 필터와 검사를 담당합니다. 화면은 `miwork/public/`, DB 준비 SQL은 `database/`, 자동 검사는 `tests/`에 있습니다.

## 공개본의 데이터

운영 환경변수·계정·비밀번호·수집 원문·DB 백업·작업 로그·운영 Git 이력은 포함하지 않습니다. `public/roster.json`의 254명은 테스트 호환용 **가상 명단**이며 실제 블로거나 메이트 선정 이력이 아닙니다. `reference.json`은 출력 구조 예제입니다. 예제의 출처와 작성자는 가상 값입니다. 실제 수집에는 허락받은 대상 명단으로 교체해야 합니다.

## 설치 및 검사

Node.js 24 이상, Python 3, pnpm이 필요합니다.

```sh
git clone https://github.com/jichuuni/mateat-recipe-collector.git
cd mateat-recipe-collector
pnpm install --frozen-lockfile
pnpm test
```

테스트는 가상 자료와 로컬 PGlite를 사용하며 실제 모델 비용이 발생하지 않습니다. 운영 설정과 실제 AI 호출 검증은 별도로 필요합니다.

## Supabase와 로그인 준비

1. 별도의 빈 Supabase 프로젝트를 준비합니다. 이 공개본은 Auth와 작업 DB를 같은 프로젝트에 두는 구성을 권장합니다.
2. `src/auth.js` 첫 줄의 `SUPABASE_PROJECT`를 자신의 프로젝트 참조 ID로 바꿉니다. 현재 값 `abcdefghijklmnopqrst`는 가상 값입니다. DB 연결은 이 프로젝트로 제한됩니다. 다른 DB 프로젝트가 필요하면 `miwork/database.mjs`의 명시적 허용 목록도 함께 설정합니다.
3. `.env.example`을 `.env`로 복사하고 아래 값을 자신의 환경에서 채웁니다.
4. 설정 후 `node miwork/setup.mjs --apply`로 빈 프로젝트에 테이블을 만듭니다. 이미 운영 중인 DB에 새 프로젝트용 SQL을 실행하지 마세요.
5. Supabase Authentication에서 이메일·비밀번호 계정을 만들고 이메일 확인을 완료합니다. 관리자 SQL Editor에서 해당 사용자의 UUID를 `public.collector_members(user_id, active)`에 등록합니다. 허용 이메일도 일치해야 합니다.

| 환경변수 | 입력 내용 |
|---|---|
| SUPABASE_URL | 자신의 Auth 프로젝트 HTTPS URL |
| SUPABASE_PUBLISHABLE_KEY | 해당 프로젝트 publishable 또는 anon 키 |
| COLLECTOR_ALLOWED_EMAILS | 로그인 허용 이메일, 쉼표로 구분 |
| COLLECTOR_DATABASE_URL | PostgreSQL 직접 또는 Session pooler 연결 문자열, 서버 비밀값 |
| COLLECTOR_DATABASE_PROJECT | 작업 DB 프로젝트 참조 ID |
| COLLECTOR_AI_MODEL | MiWork에서 접근 승인된 모델 별칭 |
| COLLECTOR_MODEL_ALLOWED_HOSTS | 관리형 내부 모델 주소 사용 시 승인된 실제 호스트 |
| COLLECTOR_WORKER_ENABLED | 실행기를 시작하려면 true |
| COLLECTOR_LIVE_COLLECTION_ENABLED | 실제 수집을 시작하려면 true |
| COLLECTOR_WORKER_MODE | split이면 원문·AI 경로 분리, serial이면 단일 처리 |
| COLLECTOR_AI_CONCURRENCY | split의 AI 동시 처리 수, 최대 2 |
| PYTHON_BIN | 필요할 경우 Python 실행 파일 경로 |

MiWork는 `MINIAPP_LLM_BASE_URL`, `MINIAPP_LLM_API_KEY`를 앱에 주입합니다. 공개 저장소에는 키를 넣지 않습니다. 이 코드는 MiWork 모델 게이트웨이에 맞춰져 있으며 개인 OpenAI API 연결은 구현하지 않았습니다. 기본 모델 별칭은 `gpt-5.6-luna`이고 실제 사용 가능 여부는 학교 앱 승인에 따릅니다.

```sh
node miwork/setup.mjs --apply
pnpm start
```

기본 포트는 3000입니다. `/healthz`로 서버 상태를 확인하고 `/collector`에서 로그인합니다. 로그인 쿠키가 Secure이므로 실제 이용은 HTTPS로 제공하세요. 로컬 HTTP는 서버·건강 상태 확인용입니다. `.env`의 두 실행 플래그는 기본 false로 두었습니다. 설정 확인 후 실제 작업을 시작할 때 true로 바꿉니다.

## 수집 명단과 범위

`public/roster.json`의 `rows`에는 `id`, `name`, `selected_months`, `selection_year`, `ai_briefing_citation_count`를 넣습니다. 출처·선정 연도·인용수의 확인 상태도 사실대로 기록하세요. 화면에서 허용 기간 내 작성일 범위를 선택합니다. 현재 코드의 기본 기간 상수는 `src/scope.js`에 있습니다. 다른 시기 프로젝트에서는 이 값과 관련 테스트를 함께 조정하세요.

원문 전용 작업은 레시피를 생성하지 않습니다. AI 추출 작업도 후보 필터에서 제외되거나 유효한 레시피가 없으면 recipes 행이 생기지 않을 수 있습니다. 자동 검사를 통과했다는 사실은 내용 정확성을 보증하지 않습니다. 불확실성은 DB에 남습니다. 이미지 OCR과 이미지 속 광고 문구 검사는 포함되어 있지 않습니다.

## 배포

이 저장소는 수집 서버 소스 공유용입니다. GitHub에 올리는 것만으로 서버나 DB가 실행되지는 않습니다. MiWork 또는 별도 Node 서버에서 실행하고 DB·Auth·모델 접근을 따로 준비해야 합니다. 기존 Python 앱에 붙일 경우 `miwork/addon.py`와 `parent_auth.py`를 이용할 수 있으며 기존 앱의 인증 계약에 맞춘 연결 작업이 필요합니다. 학교 배포용 토큰·CI 설정·기존 요리 앱 코드는 포함하지 않습니다.
