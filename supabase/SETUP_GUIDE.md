# Supabase 멀티유저 연동 & 공유 Gemini AI 프록시 설정 가이드 (약 5분)

이 설정을 한 번만 해두면:
- 지인(2~5명)들은 **GitHub 토큰이나 Gemini API 키를 전혀 발급하지 않고**, 이메일 로그인 한 번으로 **PC ↔ 스마트폰 자동 동기화**와 **공유 AI 교정·고정밀 STT·실시간 Gemini Live**를 바로 사용할 수 있습니다.
- `GEMINI_API_KEY`는 오직 Supabase 서버(Secrets)에만 보관되어 브라우저나 Git에 절대 노출되지 않습니다.
- `allowed_users` 화이트리스트와 **1인당 일일 사용량 상한**으로 외부 무단 사용·과금 폭주를 원천 차단합니다.

---

## 1단계: Supabase 무료 프로젝트 생성
1. [supabase.com](https://supabase.com)에서 무료 회원가입 / 로그인 → **New Project** 생성 (리전: **Northeast Asia (Seoul)** 추천).
2. 프로젝트 생성 후 왼쪽 메뉴 **Authentication → Providers → Email**에서:
   - **Enable Email provider** 켜기
   - 지인 가입을 간편하게 하려면 **Confirm email**을 꺼두시면 이메일 인증 링크 없이 바로 가입·로그인됩니다. (켜두셔도 됩니다.)

## 2단계: DB 테이블 & 보안(RLS) 생성
1. 왼쪽 메뉴 **SQL Editor → New query** 클릭.
2. 이 저장소의 [`supabase/schema.sql`](./schema.sql) 내용 전체를 붙여넣고 **Run** 클릭.
3. 본인 및 초대할 지인 이메일을 `allowed_users`에 등록 (SQL Editor에서 실행):
```sql
insert into public.allowed_users (email, display_name, daily_text_limit, daily_stt_limit, daily_tts_limit, daily_live_limit)
values
  ('내이메일@gmail.com', '관리자', 150, 80, 60, 10),
  ('지인1@gmail.com', '지인1', 80, 40, 30, 5),
  ('지인2@gmail.com', '지인2', 80, 40, 30, 5)
on conflict (email) do update set enabled = true;
```
> 언제든 Supabase **Table Editor → `allowed_users`**에서 지인을 추가/비활성화하거나 일일 한도를 바꿀 수 있습니다.

## 3단계: Gemini API 키를 서버 비밀값(Secrets)에 등록 & Edge Function 배포
로컬 터미널(PowerShell)에서 프로젝트 폴더(`C:\workspace\English-Speaking-study-app`)로 이동한 뒤 아래 4줄만 실행하세요:

```powershell
# 1. Supabase CLI 로그인 (최초 1회)
npx supabase login

# 2. 생성한 프로젝트 연결 (<PROJECT_REF>는 대시보드 URL의 프로젝트 ID)
npx supabase link --project-ref <PROJECT_REF>

# 3. 내 Gemini API 키를 서버 비밀값으로 안전하게 등록
npx supabase secrets set GEMINI_API_KEY="AIzaSy...내_제미나이_키"

# 4. Edge Function 2개 배포 (JWT 검증은 함수 내부에서 수행하므로 --no-verify-jwt 불필요, 기본 배포)
npx supabase functions deploy gemini-proxy
npx supabase functions deploy gemini-live-token
```

## 4단계: 웹앱에 프로젝트 URL & Anon Key 연결
1. Supabase 대시보드 **Project Settings → API**에서 아래 2개 값을 복사합니다:
   - **Project URL** (`https://xxxxx.supabase.co`)
   - **anon / public key** (공개용 키이며 RLS로 보호되므로 프론트엔드에 넣어도 안전합니다)
2. [`assets/supabase-config.js`](../assets/supabase-config.js) 파일에 두 값을 붙여넣고 `git commit && git push`하면 즉시 활성화됩니다!

---

## 자동 적용되는 가성비 모델 분배 (서버에서 강제)
| 기능 | 기본 모델 | 자동 폴백 |
| :--- | :--- | :--- |
| Step 3 단건 즉시 교정 / 턴제 대화 / 마무리 요약 | `gemini-3.5-flash-lite` (가성비·초고속) | `gemini-3.1-flash-lite` |
| Step 3 전체 일괄 교정 / 60초 OPIc 채점 / Live 코칭 리포트 | `gemini-4-hydrogen` (고정밀) | `gemini-3.5-flash-lite` → `3.1` |
| 고정밀 AI STT (선택 시) | `gemini-transcribe-1` | `gemini-3.5-transcribe` → `3.5-flash-lite` |
| 예문 TTS | 무료 브라우저 TTS 기본 (옵션 시 `gemini-3.8-flash-lite-tts` + 영구 캐시) | 브라우저 TTS |
| Step 4 실시간 음성 | `gemini-4-live` (단발성 Ephemeral Token) | — |
