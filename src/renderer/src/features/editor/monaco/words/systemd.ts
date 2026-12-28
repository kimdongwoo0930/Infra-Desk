// systemd 단위 파일. man systemd.unit, systemd.service, systemd.timer, systemd.exec의 구역과 설정 이름
export const SYSTEMD = [
  'Unit', 'Service', 'Install', 'Timer', 'Socket', 'Mount',
  'Description', 'Documentation', 'After', 'Before', 'Requires', 'Wants', 'BindsTo', 'PartOf', 'Conflicts', 'ConditionPathExists',
  'Type', 'ExecStart', 'ExecStartPre', 'ExecStartPost', 'ExecStop', 'ExecReload', 'Restart', 'RestartSec', 'TimeoutStartSec', 'TimeoutStopSec',
  'User', 'Group', 'WorkingDirectory', 'Environment', 'EnvironmentFile', 'StandardOutput', 'StandardError', 'SyslogIdentifier',
  'LimitNOFILE', 'KillMode', 'KillSignal', 'PIDFile', 'RemainAfterExit', 'NoNewPrivileges', 'ProtectSystem', 'PrivateTmp',
  'OnCalendar', 'OnBootSec', 'OnUnitActiveSec', 'Persistent', 'AccuracySec', 'RandomizedDelaySec',
  'ListenStream', 'WantedBy', 'RequiredBy', 'Alias',
  'simple', 'oneshot', 'forking', 'notify', 'always', 'on-failure', 'journal',
  'multi-user.target', 'network.target', 'network-online.target', 'timers.target', 'sockets.target'
]
