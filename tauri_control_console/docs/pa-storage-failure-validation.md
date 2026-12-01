# PA host storage exhaustion

On 2026-11-30, the reported symptom was a PA acquisition failing when the
host disk ran out of space. The original host receiver converted write and
flush failures directly to operating-system strings, while the UI could label
an output-open failure as a TCP connection failure. It also marked the TCP
receiver connected before opening its output file.

The receiver now identifies full-disk errors and includes the affected
output path. It reports ready only after the output file opens. When a full
disk is observed during acquisition, the UI attempts capture stop and
scheduler abort/park and reports when either outcome cannot be confirmed.
The prompt warns that the partial file may be incomplete. Temporary-file
preparation errors use the same classification. The PA panel remains mounted
when switching tabs, so its status poll can also report errors in the
background. No hardware behavior is inferred from a host-side test.

Verification uses a Linux loopback TCP source writing through the real Rust
receiver to `/dev/full` (no disk is filled), an output-open failure, frontend
unit tests, and an isolated browser with simulated board and Tauri responses.
The browser test verifies notification and stop/park request order after
switching away from PA Imaging. It is not a live board test, and does not
verify behavior if the host application or network has already failed.
Native macOS and Windows builds were not tested.
