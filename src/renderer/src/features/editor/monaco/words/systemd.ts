// systemd 단위 파일. man systemd.unit, systemd.service, systemd.timer, systemd.exec의 구역과 설정 이름
// 적힌 차례로 보여 준다. 자주 쓰는 것이 앞
export const SYSTEMD = [
  'ExecStart', 'Restart', 'User', 'WorkingDirectory', 'Environment', 'After', 'WantedBy', 'RestartSec',
  'Unit', 'Service', 'Install', 'Timer', 'Socket', 'Mount', 'Description', 'Documentation', 'Before', 'Requires', 'Wants',
  'BindsTo', 'PartOf', 'Conflicts', 'ConditionPathExists', 'Type', 'ExecStartPre', 'ExecStartPost', 'ExecStop', 'ExecReload',
  'TimeoutStartSec', 'TimeoutStopSec', 'Group', 'EnvironmentFile', 'StandardOutput', 'StandardError', 'SyslogIdentifier',
  'LimitNOFILE', 'KillMode', 'KillSignal', 'PIDFile', 'RemainAfterExit', 'NoNewPrivileges', 'ProtectSystem', 'PrivateTmp',
  'OnCalendar', 'OnBootSec', 'OnUnitActiveSec', 'Persistent', 'AccuracySec', 'RandomizedDelaySec', 'ListenStream',
  'RequiredBy', 'Alias', 'simple', 'oneshot', 'forking', 'notify', 'always', 'on-failure', 'journal', 'multi-user.target',
  'network.target', 'network-online.target', 'timers.target', 'sockets.target'
]
