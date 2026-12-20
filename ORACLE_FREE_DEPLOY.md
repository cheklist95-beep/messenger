# Snichat — Oracle Cloud Always Free deployment

This is an isolated deployment path. It does not change the production Render service, the Upstash database, Supabase Storage, the Android app URL, or the push-notification implementation.

## Cost and limitations

Use only Oracle resources marked **Always Free Eligible**. Oracle documents up to 2 Ampere A1 OCPUs and 12 GB RAM in the home region, plus 200 GB total block volume. The account signup normally requires a payment card for verification. Do not upgrade to Pay As You Go and do not create resources that are not marked Always Free. Capacity is not guaranteed. Oracle may reclaim an Always Free VM if CPU, network, and (for A1) memory utilization all remain below 20% at the 95th percentile over seven days. See:
- https://www.oracle.com/cloud/free/
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

## 1. Create the free VM

1. Open https://cloud.oracle.com/ and create/sign in to one Oracle Cloud Free Tier account.
2. Select a home region close to Frankfurt if available (for example, Frankfurt). Home region cannot be changed later.
3. Create a VM instance using an Ubuntu image marked **Always Free Eligible**.
4. Choose **VM.Standard.A1.Flex** and stay within **1 OCPU and 6 GB RAM** for the initial test (within the 2 OCPU / 12 GB Always Free maximum). If A1 capacity is unavailable, do not choose a paid shape.
5. Assign a public IPv4 address and add your SSH public key at instance creation. Save the private key securely; it is not uploaded to GitHub in plaintext anywhere except as a GitHub Actions secret.
6. In the VCN security list or network security group, add inbound TCP rules for ports **22, 80, and 443**. Restrict SSH (22) to your own IP when possible. Do not open port 10000 publicly.
7. Copy the VM's public IPv4 address.

## 2. DNS hostname for HTTPS

For the initial test, use a free wildcard DNS hostname:
- If the public IP is `203.0.113.10`, set the hostname to `203.0.113.10.nip.io`.
- Replace the example with the VM's actual public IPv4 address.

The deployment workflow configures Nginx and requests a free Let's Encrypt certificate for this hostname. It then verifies the dedicated `/__snichat_health` endpoint over public HTTPS. Port 80 and 443 must be reachable from the internet.

## 3. Add GitHub Actions secrets

Open https://github.com/cheklist95-beep/messenger/settings/secrets/actions and add:

| Secret | Value |
|---|---|
| `ORACLE_HOST` | VM public IPv4 address |
| `ORACLE_USER` | `ubuntu` for the standard Ubuntu image |
| `ORACLE_SSH_PRIVATE_KEY` | Full private SSH key matching the public key installed on the VM |
| `ORACLE_SSH_KNOWN_HOSTS` | Output of `ssh-keyscan -H VM_PUBLIC_IP` from a trusted terminal after verifying the VM fingerprint |
| `ORACLE_DOMAIN` | `VM_PUBLIC_IP.nip.io` using the real address |
| `UPSTASH_URL` | Existing Render value |
| `UPSTASH_TOKEN` | Existing Render value |
| `SUPABASE_URL` | Existing Render value |
| `SUPABASE_SECRET_KEY` | Existing Render `SUPABASE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY` value |
| `VAPID_PUBLIC` | Existing Render value |
| `VAPID_PRIVATE` | Existing Render value |

Do not paste any private key or service secret into chat, issues, or commits. The VAPID pair must be copied unchanged to preserve existing push subscriptions.

To obtain the SSH host key entry, use `ssh-keyscan -H VM_PUBLIC_IP` only after independently verifying the VM host fingerprint in the Oracle console. Store the resulting line(s) as `ORACLE_SSH_KNOWN_HOSTS`.

## 4. Deploy

After the VM and secrets are ready, say **«VM готова, секреты добавлены»**. After the VM and all secrets are ready, I will add the dedicated `.deploy-oracle` trigger file to this branch. That single commit will start the GitHub Actions deployment workflow. The workflow is intentionally not triggered by its own setup commits. It installs Node.js, deploys the current `main` app code, configures systemd, Nginx and HTTPS, then checks the public endpoint.

The workflow is deliberately isolated on `oracle-cloud-free-deploy`. It deploys the current `main` application code and does not modify Render or change the Android app URL. The health endpoint reports only readiness flags and does not expose credentials. We will first test the new HTTPS hostname from the phone without VPN; only after that succeeds should a separate APK be built with the new URL.

## Important

- Do not delete the Render service, Upstash database, Supabase project, or existing Worker.
- Do not change the app URL yet.
- Do not upgrade the Oracle account to a paid plan.
- If Oracle cannot provision an Always Free VM in the chosen home region, stop; do not select a paid shape.
- This is a free-tier test deployment, not an uptime guarantee. A free provider can change limits or reclaim idle resources.
