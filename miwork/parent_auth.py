"""Reuse a primary app's existing authenticator for the collector route only."""
from http.cookies import SimpleCookie

def primary_guard(settings,authenticator,configuration_error):
    def guard(scope):
        try:
            headers={k.decode('latin-1'):v.decode('latin-1') for k,v in scope['headers']}
            if settings.auth_mode=='miwork_jwt':
                cookies=SimpleCookie();cookies.load(headers.get('cookie',''))
                found=cookies.get(settings.jwt_cookie_name);token=found.value if found else None
            else:token=headers.get('authorization','').removeprefix('Bearer ') or None
            authenticator.authenticate(token)
            return None
        except configuration_error:return 503,'학교 계정 연결 설정을 확인해 주세요.'
        except Exception:return 401,'학교 플랫폼에서 로그인한 뒤 앱을 열어 주세요.'
    return guard
