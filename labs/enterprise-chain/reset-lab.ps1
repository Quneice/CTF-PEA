param(
    [string]$LabHost = '192.168.33.128',
    [string]$User = 'lin'
)
# Windows-side one-click helper. SSH must be enabled on the lab host; the
# password is prompted by ssh and never stored in this file.
#
#   powershell -ExecutionPolicy Bypass -File reset-lab.ps1
#
# If SSH is disabled for isolation, run `cd ~/enterprise-chain && ./reset.sh`
# from the VMware console instead.
ssh "$User@$LabHost" "cd ~/enterprise-chain && ./reset.sh"
