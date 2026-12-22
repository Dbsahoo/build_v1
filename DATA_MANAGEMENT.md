# Data Management Strategy

## 📂 Data Folder Status

The `/data` folder (676 MB) contains essential trading data but is NOT committed to Git due to GitHub's 100 MB file size limit.

### What's in the Data Folder
- **algotradebot.db** (287 MB) - SQLite database with trade history
- **candles/** - Historical market data (OHLC) for 50+ symbols
- **kite_intraday/** - Detailed intraday trade logs (134 directories)
- **paper.json** - Paper trading records and results
- **tokens.json** - Stock market token mappings
- **connectors.json** - API connector configuration
- **yahoo/** - Yahoo Finance historical data

### Why It's Not in Git
GitHub blocks files > 100 MB. The database file alone is 287 MB.

### Options for Data Management

#### Option 1: Git LFS (Recommended for small teams)
```bash
# In build/node folder:
git lfs install
git lfs track "*.db"
git add data/
git commit -m "Add data with Git LFS"
git push origin master

# Note: Requires Git LFS credit/storage
```

#### Option 2: Separate Data Repository
```bash
# Create new repo: https://github.com/Dbsahoo/data-v1
cd data/
git init
git remote add origin https://github.com/Dbsahoo/data-v1
git add .
git commit -m "Initial data commit"
git push origin master
```

#### Option 3: Cloud Storage
- AWS S3
- Google Cloud Storage
- Dropbox / OneDrive
- Use `download-data.sh` script to fetch on deployment

#### Option 4: Keep Local Only
- Data folder is in `.gitignore`
- Remains in local working directory
- Good for development/testing
- Not suitable for distributed teams or CI/CD

## 🔐 Configuration Files

### config.env.example (Public Template)
Template with placeholder values - safe to commit:
```
KITE_API_KEY=your_api_key_here
KITE_API_SECRET=your_api_secret_here
KITE_ACCESS_TOKEN=your_access_token_here
```

### config.env (Local Secrets)
Your actual credentials - NEVER commit:
- Located in root directory
- In .gitignore (not tracked by git)
- Contains real Zerodha API credentials

**Setup Instructions:**
1. Copy config.env.example to config.env
2. Fill in your actual Zerodha credentials
3. Never commit config.env
4. Keep config.env secure and local only

## 📊 Current Repository Setup

**Repository:** https://github.com/Dbsahoo/build_v1

### What's Committed
✅ Compiled application files
✅ package.json & package-lock.json
✅ Source code (src/, web/, test/)
✅ Configuration template (config.env.example)
✅ Documentation & scripts

### What's NOT Committed
❌ data/ folder (676 MB) - In .gitignore
❌ config.env - Contains secrets (In .gitignore)
❌ node_modules/ - Can be reinstalled (In .gitignore)
❌ .env files - Security risk (In .gitignore)

## 🚀 For Production Deployment

**Recommended Approach:**
1. Use Option 2 or 3 for data management
2. Create download script for CI/CD pipelines
3. Store credentials in environment variables or secret manager
4. Example deployment script:

```bash
#!/bin/bash
# download-data.sh
echo "Downloading data..."
git clone https://github.com/Dbsahoo/data-v1 data
# or: aws s3 sync s3://my-bucket/data . 
# or: gsutil -m cp -r gs://my-bucket/data .

echo "Setting up config..."
cp config.env.example config.env

# Use environment variables for secrets (never hardcode)
echo "KITE_API_KEY=$KITE_API_KEY" > config.env
echo "KITE_API_SECRET=$KITE_API_SECRET" >> config.env
echo "KITE_ACCESS_TOKEN=$KITE_ACCESS_TOKEN" >> config.env

npm install
npm start
```

## ✅ Verification

Data folder is properly managed:
```bash
$ git status
# data/ not listed (in .gitignore)

$ ls -la data/
# data folder exists locally with 676 MB

$ git ls-files | grep data/
# No results (not in git tracking)
```

---
**Last Updated:** 2026-12-22
**Repository:** https://github.com/Dbsahoo/build_v1
