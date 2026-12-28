// Compose 파일. docs.docker.com/reference/compose-file/ 의 services, networks, volumes 절에 있는 이름과 값
// 적힌 차례로 보여 준다. 자주 쓰는 것이 앞
export const COMPOSE = [
  'services', 'image', 'ports', 'volumes', 'environment', 'restart', 'env_file', 'depends_on', 'networks', 'command', 'build', 'container_name', 'healthcheck', 'always', 'unless-stopped',
  'configs', 'secrets', 'include', 'name', 'context', 'dockerfile', 'args', 'target', 'platform', 'pull_policy', 'profiles',
  'extends', 'hostname', 'entrypoint', 'working_dir', 'user', 'init', 'tty', 'stdin_open', 'expose', 'network_mode',
  'extra_hosts', 'dns', 'aliases', 'driver', 'driver_opts', 'external', 'internal', 'labels', 'condition', 'links',
  'on-failure', 'test', 'interval', 'timeout', 'retries', 'start_period', 'disable', 'service_started', 'service_healthy',
  'service_completed_successfully', 'logging', 'options', 'json-file', 'max-size', 'max-file', 'deploy', 'replicas',
  'resources', 'limits', 'reservations', 'cpus', 'memory', 'mem_limit', 'shm_size', 'ulimits', 'devices', 'cap_add',
  'cap_drop', 'privileged', 'security_opt', 'sysctls', 'tmpfs', 'read_only', 'stop_grace_period', 'stop_signal'
]
