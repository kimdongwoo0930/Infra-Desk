// nginx. nginx.org/en/docs/dirindex.html 의 지시어 가운데 자주 쓰는 것
// 적힌 차례로 보여 준다. 자주 쓰는 것이 앞
export const NGINX = [
  'server', 'server_name', 'listen', 'location', 'proxy_pass', 'proxy_set_header', 'root', 'ssl_certificate',
  'upstream', 'http', 'events', 'stream', 'include', 'index', 'try_files', 'return', 'rewrite', 'alias', 'error_page',
  'access_log', 'error_log', 'log_format', 'proxy_http_version', 'proxy_read_timeout', 'proxy_connect_timeout', 'proxy_send_timeout',
  'proxy_buffering', 'proxy_redirect', 'proxy_cache', 'fastcgi_pass', 'fastcgi_param', 'ssl_certificate_key', 'ssl_protocols',
  'ssl_ciphers', 'ssl_prefer_server_ciphers', 'ssl_session_cache', 'client_max_body_size', 'keepalive_timeout', 'sendfile',
  'tcp_nopush', 'gzip', 'gzip_types', 'add_header', 'expires', 'worker_processes', 'worker_connections', 'default_type',
  'types', 'charset', 'autoindex', 'allow', 'deny', 'auth_basic', 'auth_basic_user_file', 'limit_req', 'limit_req_zone',
  'resolver', 'map', 'set', 'Host', 'X-Real-IP', 'X-Forwarded-For', 'X-Forwarded-Proto', 'Upgrade', 'Connection', 'http2',
  'default_server', 'permanent', 'redirect'
]
