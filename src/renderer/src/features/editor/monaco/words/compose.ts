// Compose 파일. docs.docker.com/reference/compose-file/ 의 services, networks, volumes 절에 있는 이름과 값
export const COMPOSE = [
  'services', 'networks', 'volumes', 'configs', 'secrets', 'include', 'name',
  'image', 'build', 'context', 'dockerfile', 'args', 'target', 'platform', 'pull_policy', 'profiles', 'extends',
  'container_name', 'hostname', 'command', 'entrypoint', 'working_dir', 'user', 'init', 'tty', 'stdin_open',
  'ports', 'expose', 'network_mode', 'extra_hosts', 'dns', 'aliases', 'driver', 'driver_opts', 'external', 'internal',
  'environment', 'env_file', 'labels', 'depends_on', 'condition', 'links',
  'restart', 'always', 'unless-stopped', 'on-failure',
  'healthcheck', 'test', 'interval', 'timeout', 'retries', 'start_period', 'disable',
  'service_started', 'service_healthy', 'service_completed_successfully',
  'logging', 'options', 'json-file', 'max-size', 'max-file',
  'deploy', 'replicas', 'resources', 'limits', 'reservations', 'cpus', 'memory', 'mem_limit', 'shm_size', 'ulimits',
  'devices', 'cap_add', 'cap_drop', 'privileged', 'security_opt', 'sysctls', 'tmpfs', 'read_only', 'stop_grace_period', 'stop_signal'
]
