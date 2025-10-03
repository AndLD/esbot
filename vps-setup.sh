sudo apt update
sudo apt upgrade -y
# if you see "Temporary failure resolving 'archive.ubuntu.com'" try to change DNS server:
# echo "nameserver 8.8.8.8" | sudo tee /etc/resolv.conf > /dev/null

sudo apt install git -y
sudo apt install curl -y

curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.0/install.sh | bash
source ~/.bashrc
nvm install 20.14.0
npm install -g typescript 
npm install -g pm2

# If Apache is installed, remove it
# sudo update-rc.d apache2 disable
# sudo update-rc.d -f apache2 remove
# sudo systemctl disable apache2
# sudo systemctl stop apache2
# sudo apt-get purge apache2 apache2-utils apache2.2-bin apache2-common
# sudo rm -rf /etc/apache2
# sudo apt remove apache2*

# Install Google Chrome, xvfb for Puppeteer
wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install ./google-chrome-stable_current_amd64.deb -y
export CHROME_PATH=$(which google-chrome)
sudo apt-get install xvfb -y
sudo apt install openbox -y
# Install xfce, Google Remote Desktop to be able to go and pick per IP headers/cookies from websites for parsing
sudo apt install xfce4 -y
wget https://dl.google.com/linux/direct/chrome-remote-desktop_current_amd64.deb
sudo apt install ./chrome-remote-desktop_current_amd64.deb -y
# Add new user for setting up Google Remote Desktop
sudo adduser --disabled-password --gecos "" user1 && echo "user1:***" | sudo chpasswd && sudo usermod -aG sudo user1
# ---
# To change password:
# sudo passwd user1
# ---

# sudo su user1
# Run if no Xfce available during GRD connect:
# echo "exec startxfce4" > /home/user1/.chrome-remote-desktop-session

# Run Google Chrome only with normal user agent:
# google-chrome --user-agent="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36" --disable-features=UserAgentClientHint

# sudo apt install openvpn

git clone https://github.com/KirillHat/esbot.git
cd esbot

# Create self-signed certificate
# openssl req -x509 -newkey rsa:2048 -keyout private.key -out certificate.crt -days 365 -subj "/CN=192.168.1.100" -extensions SAN -config <(echo "[req]"; echo distinguished_name=req; echo "[SAN]"; echo subjectAltName=IP:192.168.1.100)

# To use self signed certificate copy it to VPS and apply:
# export NODE_EXTRA_CA_CERTS=/root/cert.pem

# copy corresponding .env.production file

npm ci
tsc

pm2 start ecosystem.config.json
# pm2 status ecosystem.config.json
pm2 save

chmod +x tail-log.sh