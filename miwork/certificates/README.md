# Supabase PostgreSQL CA

공개 인증서이며 비밀키가 아닙니다. Supabase 공식 Studio의 `apps/studio/hooks/custom-content/custom-content.json`에 정의된 프로덕션 다운로드 주소에서 받았습니다.

- 출처: https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
- SHA-256: 80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA
- 만료: 2031-04-26
- 검증: 2026-11-30 새 프로젝트의 session pooler에 인증서·호스트 검증을 유지한 실제 접속 성공.

서버는 기본적으로 이 파일을 사용합니다. 인증서가 갱신되면 공식 프로젝트 설정에서 새 인증서를 확인하고 교체하거나 `COLLECTOR_DATABASE_CA_FILE`로 명시합니다. TLS 검증을 끄지 않습니다.
