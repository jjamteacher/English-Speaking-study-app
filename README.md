# 2027 영어 스피킹 마스터 플랜 (IM1 → IH 탈출기)

12주 영어 스피킹 마스터 플랜을 웹에서 매일 학습하고 Git으로 누적 관리하기 위한 정적 웹 앱입니다.

## 주요 기능
- **12주 커리큘럼 대시보드 (`index.html`)**:
  - Phase 1~3 전체 로드맵, 완료 진도율, **연속 학습 스트릭 & 주간 리듬 캘린더**(풀세션 3회 + 숏/복습 2회)
  - **복습 퀴즈 & SRS**: 취약 표현 자동 추적(1일→3일→7일→14일) + 랜덤 복습 퀴즈
  - **🎧 내 IH 문장 라디오**: 저장한 IH 문장·스크립트 연속 라디오 재생 (미국/영국/교차 억양)
  - **📈 성장 타임캡슐 (Before/After)**: 60초 모놀로그 발화량·예상 OPIc 등급 SVG 성장 그래프 & 첫 기록 vs 최근 기록 비교
  - **누적 학습 로그 & 오답 노트**: Markdown 전체 복사 / JSON 백업·복원 / **GitHub 비공개 Gist 기반 PC↔모바일 클라우드 동기화**
- **일별 학습 페이지 (`lesson.html?id=w01-d01`)**:
  - **🔥 2분 SRS 복습 워밍업** (복습 예정 표현 자동 표시)
  - **60분 풀버전 / 30분 숏버전(Step 1+3)** 전환, 세션 타이머, **🇺🇸 US / 🇬🇧 UK / 🔀 교차** 억양 전환, TTS 속도(`0.75x / 1.0x / 1.15x`)
  - **Step 1**: 표현 5개 + 필러, 하이브리드 **Gemini 3.8 TTS / 브라우저 음성**, 3회 반복 쉐도잉, 암기 가리기, SRS 복습 등록
  - **Step 2**: 문법 뉘앙스 3분 요약 + 예문 TTS
  - **Step 3**: **3단계 탈(脫)번역 사다리** (`Lv.1 한국어` → `Lv.2 상황 키워드` → `Lv.3 오디오 즉답`), 끊김 없는 연속 STT, **Gemini 즉시 교정(교정문·IH 문장 선택 듣기 & ⭐ 저장)** + 무료 프롬프트 복사
  - **Step 4**: **실시간 Gemini 4 Live 음성 대화**(친구/OPIc 면접관/돌발 상황 역할극 + 긴급 치트시트 + 종료 후 **📊 세션 코칭 리포트**) + **⏱️ 60초 원테이크 OPIc 모놀로그 채점** + **AI 턴제 대화** + **Gemini 앱용 프롬프트 복사**
  - **마무리 노트**: 단골 실수 Top 2 + IH급 업그레이드 문장 기록 (AI 자동 요약 지원)

## 프로젝트 구조
```text
English-Speaking-study-app/
├── index.html                  # 12주 대시보드, 주간 복습 퀴즈, 누적 오답노트
├── lesson.html                 # 공통 일별 학습 페이지 UI
├── assets/
│   ├── styles.css              # 공통 스타일
│   ├── storage.js              # localStorage 진행률·설정·백업 관리
│   ├── gemini.js               # Gemini Interactions API & Gemini 4 Live WebSocket
│   ├── ui-helpers.js           # TTS, 마크다운 렌더러, ⚙️ AI 설정 모달
│   ├── dashboard.js            # 대시보드 로직
│   └── lesson.js               # 학습 페이지 로직
├── data/
│   ├── curriculum.json         # 12주 커리큘럼 & 교정 원칙
│   └── lessons/
│       ├── index.json          # 생성된 일차 목록 인덱스
│       └── w01-d01.json        # 1주차 1일차 학습 데이터 (매일 1파일씩 추가)
├── docs/
│   └── master-plan.md          # 마스터 플랜 원문 Markdown
└── scripts/
    └── new-lesson.mjs          # 새 일차 스캐폴딩 & 인덱스 자동 갱신 CLI
```

## AI 기능 설정 (안전한 개인용 BYOK)
- 코드와 Git 저장소에는 API 키가 포함되지 않습니다.
- 웹페이지 우측 상단 **⚙️ AI 설정**에서 Google AI Studio에서 발급한 Gemini API 키를 입력하면 **내 브라우저(`localStorage`)에만** 저장됩니다.
- API 키 없이도 TTS/STT, 모범 답안, 프롬프트 원클릭 복사 모드로 무료 학습이 가능합니다.

## 매일 새 학습 페이지 추가하기
```bash
# 새 일차 JSON 스캐폴딩 및 index.json 자동 갱신
node scripts/new-lesson.mjs --week 1 --day 2 --topic "집에서 요리하기"

# 기존 JSON 전체 검증 및 인덱스 재생성
node scripts/new-lesson.mjs --reindex
```

## 로컬 실행 & GitHub Pages 배포
```bash
# 로컬 서버 실행 (브라우저에서 http://localhost:8080 접속)
python -m http.server 8080
```
- **GitHub Pages 활성화**: GitHub 저장소 `Settings → Pages → Source: Deploy from a branch → Branch: main / (root)` 선택 후 저장하면 HTTPS URL에서 PC·모바일 어디서나 바로 접속해 마이크 음성 인식을 안정적으로 사용할 수 있습니다.
