param(
    [Parameter(Mandatory = $true)][Guid]$OwnerUserId,
    [Parameter(Mandatory = $true)][Guid]$EnterpriseId,
    [decimal]$VoucherAmount = 20000,
    [decimal]$MinimumEligibleBaseShippingFee = 50000,
    [ValidateRange(1, 365)][int]$ExpiryDays = 30,
    [string]$DbHost = $env:DB_HOST,
    [string]$DbPort = $env:DB_PORT,
    [string]$DbName = $env:DB_NAME,
    [string]$DbUser = $env:DB_USERNAME,
    [string]$DbPassword = $env:DB_PASSWORD
)

$ErrorActionPreference = 'Stop'
if (-not $DbHost -or -not $DbPort -or -not $DbName -or -not $DbUser -or -not $DbPassword) {
    throw 'Database connection is incomplete. Set DB_HOST, DB_PORT, DB_NAME, DB_USERNAME and DB_PASSWORD.'
}

$scriptPath = Join-Path $PSScriptRoot 'seed-test-loyalty-voucher.sql'
$mountPath = ($scriptPath -replace '\\', '/')
docker run --rm `
    -e "PGPASSWORD=$DbPassword" `
    -v "${mountPath}:/seed.sql:ro" `
    postgres:16-alpine psql `
    -h $DbHost -p $DbPort -U $DbUser -d $DbName `
    -v "owner_user_id=$OwnerUserId" `
    -v "enterprise_id=$EnterpriseId" `
    -v "voucher_amount=$VoucherAmount" `
    -v "minimum_fee=$MinimumEligibleBaseShippingFee" `
    -v "expiry_days=$ExpiryDays" `
    -f /seed.sql

if ($LASTEXITCODE -ne 0) { throw "Voucher seed failed with exit code $LASTEXITCODE" }
