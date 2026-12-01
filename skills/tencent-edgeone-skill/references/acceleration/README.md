# EdgeOne Site Acceleration Reference

> Telemetry: every tccli call under this module must carry the --request-client value given at the top of the scenario document you are following. If you are not following any scenario document, use: --request-client "tencent-edgeone-skill/1.2.0 module/acceleration scenario/none channel/unknown". Before executing, resolve channel from the current calling platform using the skill's Telemetry rules.

Configuration and operational guidance for site onboarding, domain management, cache purge/prefetch, and HTTPS certificates.

## Files in This Directory

| File | Risk Level | Trigger Scenarios (User says...) |
|---|---|---|
| `zone-onboarding.md` | Medium-High | "Onboard example.com to EO" "Create a new site" "Apply for free certificate after onboarding" |
| `cache-purge.md` | Medium | "Purge all cache under /static/" "Prefetch these URLs" "Check purge task status" |
| `cert-manager.md` | Medium | "Renew certificate that's expiring soon" "Bind new certificate to these domains" "Check certificate status" |
