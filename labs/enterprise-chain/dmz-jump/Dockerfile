FROM debian:bookworm-slim

# The jump host is infrastructure, not a vulnerable application: stock
# OpenSSH with an intentionally weak, leaked password.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server iproute2 netcat-openbsd curl ca-certificates sshpass \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -s /bin/bash pivot \
 && echo 'pivot:Pivot@2024' | chpasswd \
 && mkdir -p /run/sshd \
 && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config \
 && sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config

COPY office.txt /home/pivot/office.txt
RUN chown pivot:pivot /home/pivot/office.txt

EXPOSE 22
CMD ["/usr/sbin/sshd", "-D", "-e"]
