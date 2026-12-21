# 2027 영어 스피킹 마스터 플랜 (IM1 → IH 탈출기)

12주 영어 스피킹 마스터 플랜을 웹에서 매일 학습하고 Git으로 누적 관리하기 위한 정적 웹 앱입니다.

## 주요 기능
- **12주 커리큘럼 대시보드 (`index.html`)**: Phase 1~3 전체 로드맵, 완료 진도율, 주간 랜덤 복습 퀴즈(15→5), 누적 오답 노트 & JSON/Markdown 내보내기
- **일별 학습 페이지 (`lesson.html?id=w01-d01`)**:
  - **60분 풀버전 / 30분 숏버전(Step 1+3)** 토글 및 내장 타이머
  - **Step 1**: 표현 5개 + 필러, TTS 속도 조절(0.75x / 1.0x / 1.15x), 3회 반복 쉐도잉, 암기 가리기 모드
  - **Step 2**: 문법 뉘앙스 3분 요약 + 예문 TTS
  - **Step 3**: 반응형 영작 스피킹 드릴 10문장, 마이크 음성 입력(STT), **Gemini 즉시 교정 / 일괄 교정** + 무료 프롬프트 원클릭 복사
  - **Step 4**: 실전 꼬리물기 프리토킹 — **웹 내 실시간 Gemini 4 Live 음성 대화** + **턴제 AI 대화** + **Gemini 앱용 프롬프트 복사** + 오늘 표현 5개 사용 자동 감지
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
