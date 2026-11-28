# Acme Cloud Security Policy

## Data protection
All customer data is encrypted at rest with AES-256 and in transit with TLS 1.2 or higher. Encryption keys are managed in AWS KMS and rotated every 12 months.

## Access control
Every employee must use multi-factor authentication (MFA) to access production systems. Access is granted on a least-privilege basis and reviewed every quarter by the security team.

## Incident response
Security incidents must be reported to security@acme.example within 1 hour of discovery. Customers affected by a data breach are notified within 72 hours.

## Backups
Production databases are backed up every 6 hours. Backups are retained for 35 days and restore tests run monthly.
