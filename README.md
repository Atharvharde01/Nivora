# NIVORA – Simulated Stock Trading Platform

### Trade. Learn. Evolve.

NIVORA is a full-stack simulated stock trading and portfolio management platform. It allows users to practise buying and selling stocks, explore market movements, manage a virtual portfolio, and understand how a trading platform works — without risking real money.

It provides a trading dashboard with market charts, watchlists, simulated Buy/Sell orders, holdings, positions, order history, and portfolio performance.

**Live Website:** https://nivora-lilac.vercel.app

**Note:** NIVORA is a practice and simulation platform. It does not execute real stock market transactions or connect users to a live brokerage account. Market movements and benchmark indices are simulated.

---

## 1. What is NIVORA?

NIVORA is a web-based stock trading simulator designed to provide users with a practical trading experience.

In a traditional stock market, investors use a trading platform to view stock prices, analyse market movements, place orders, and track their investments.

NIVORA provides a similar experience in a virtual environment.

Users receive a practice trading account with virtual funds. They can explore available instruments, place simulated market orders, and track how their virtual portfolio changes as simulated market prices move.

The platform is designed to make stock trading easier to understand through a simple interface and practical experience.

## 2. What Can You Do With NIVORA?

### User Authentication
- Create an account using your email address.
- Verify your identity using a one-time password (OTP) sent to your email.
- Sign in without maintaining a traditional password.
- Manage your profile and account sessions.

### Markets
- Explore the available equity instruments.
- View simulated market movements.
- Monitor synthetic benchmark indices such as NIFTY 50 and SENSEX.
- View interactive stock charts and price information.

### Watchlist
- Keep track of selected stocks.
- Select an instrument to view its market information.
- Access instruments directly from your trading workspace.

### Simulated Trading
- Place Buy and Sell market orders.
- Specify the quantity of shares.
- View indicative prices and estimated order values.
- Execute trades using the platform's simulated order execution engine.

### Portfolio Management
- Monitor your available virtual cash balance.
- View invested amounts and current portfolio value.
- Track holdings and open positions.
- Monitor realized and unrealized profit or loss (P&L).
- Review previous orders and executed trades.

---

## 3. How to Use the NIVORA Trading Platform

### Step 1: Open NIVORA

Visit:

https://nivora-lilac.vercel.app

You will land on the NIVORA public website.

### Step 2: Create an Account or Sign In

1. Click on Sign Up.
2. Enter your full name (required before requesting an OTP; existing users retain their registered name after verification).
3. Enter your email address and click **Get OTP**.
4. Enter the 6-digit OTP received in your email.
5. Verify the OTP to complete registration or sign in.

NIVORA uses passwordless email OTP authentication.

### Step 3: Explore Your Dashboard

After successful authentication, you will enter the trading dashboard.

The dashboard provides an overview of your practice account, including:

- Available cash balance
- Invested amount
- Current portfolio value
- Total profit or loss
- Selected instrument and its chart

### Step 4: Explore the Markets

Open the Markets section to explore available market instruments.

You can view synthetic benchmark indices such as:

- NIFTY 50
- SENSEX

You can also explore individual equity instruments and view their market information.

**Important:** Benchmark indices cannot be traded directly. Select an individual tradable equity instrument to place an order.

### Step 5: Add and Explore Stocks in Your Watchlist

Use the Watchlist or Marketwatch section to explore and keep track of selected instruments.

Select an instrument to view its chart, price information, and available trading actions.

### Step 6: Place a BUY Order

To purchase shares using your practice account:

1. Select a tradable stock.
2. Click on BUY.
3. Enter the quantity of shares.
4. Review the indicative market price and estimated total value.
5. Click the BUY button to submit your order.
6. Check the execution result.

The backend determines the final simulated execution price when the order is received.

Make sure your practice account has sufficient available funds.

### Step 7: Place a SELL Order

To sell shares from your practice portfolio:

1. Select a stock that you currently hold.
2. Click on SELL.
3. Enter the quantity of shares.
4. Review the order details.
5. Submit the SELL order.
6. Check the execution result.

You cannot sell more shares than your available holdings.

### Step 8: Track Your Trading Activity

NIVORA provides dedicated sections to monitor your trading activity:

| Section | Purpose |
|---|---|
| Dashboard | Overview of your account and portfolio |
| Markets | Explore market indices and instruments |
| Orders | View submitted orders and their status |
| Trades | View executed trading transactions |
| Holdings | Track the stocks held in your portfolio |
| Positions | Monitor your trading positions |
| Funds | Review your available practice account funds |
| Apps | Access the available platform applications |

You can also update your profile or log out using the account menu.

---

## 4. System Architecture

NIVORA follows a modular full-stack architecture. The project is maintained as a monorepo containing three main applications:

1. Frontend – Public Website
2. Dashboard – Trading Interface
3. Backend – API and Trading Logic

MongoDB Atlas is used to store application and trading data.

### Architecture Diagram

```text
                 USER / WEB BROWSER
                         |
                         |
                         v
                  VERCEL PLATFORM
                         |
             Single Domain Architecture
                         |
             +-----------+-----------+
             |                       |
             v                       v
       FRONTEND WEBSITE        TRADING DASHBOARD
          React.js                 React.js
             |                       |
          Landing                 Dashboard
          Signup                  Watchlist
          About                   Markets
          Products                Orders
          Support                 Holdings
                                  Positions
                                  Trades
                                      |
                                      |
                    API REQUESTS (/auth, /api, /health)
                                      |
                                      v
                              VERCEL API PROXY
                                      |
                                      v
                             BACKEND SERVER
                              Render Hosting
                                      |
                              Node.js + Express
                                  TypeScript
                                      |
              +---------------------+---------------------+
              |                     |                     |
              v                     v                     v
        Authentication        Market Engine          Trading Engine
              |                     |                     |
              v                     v                     v
          Email OTP           Simulated Prices        Buy / Sell Orders
          JWT Sessions        Market Indices          Order Execution
          User Sessions       Market Charts           Trade Records
              |                     |                     |
              +---------------------+---------------------+
                                      |
                                      v
                              MONGODB ATLAS
                                      |
                       +--------------+--------------+
                       |              |              |
                       v              v              v
                     Users         Accounts       Watchlists
                     Orders        Trades         Holdings
                     Portfolio     Ledger         Market Data
```

### How the Architecture Works

**1. Frontend**

The frontend is the public-facing website of NIVORA.

It is built with React and TypeScript and provides the landing page, product information, signup flow, and other public pages.

**2. Dashboard**

The dashboard is a separate React and TypeScript application.

It provides the actual trading experience, including market information, watchlists, charts, order placement, holdings, positions, and portfolio summaries.

**3. Backend**

The backend is built using Node.js, Express.js, and TypeScript.

It handles the application's main business logic:

- Email OTP authentication and session management.
- User and practice account management.
- Market simulation and market data.
- Watchlist management.
- Buy and Sell order processing.
- Trade execution and transaction records.
- Portfolio and holdings calculations.

**4. Database**

MongoDB Atlas is used as the primary database.

It stores user information, practice account data, watchlists, orders, trades, holdings, portfolio records, and market-related data.

**5. Deployment and API Communication**

NIVORA uses a single-domain deployment architecture.

- Vercel hosts the public website and trading dashboard.
- The public website is served from `/`.
- The dashboard is served from `/dashboard`.
- Render hosts the backend API.
- Vercel routes `/auth/*`, `/api/*`, `/health`, and `/health/*` requests to the backend on Render.
- MongoDB Atlas stores persistent application data.

This architecture allows both frontend applications to communicate with the backend through the same website origin.

---

## 5. Technology Stack

| Component | Technology |
|---|---|
| Frontend | React.js, TypeScript |
| Trading Dashboard | React.js, TypeScript |
| UI Components | Material UI |
| Charts | Chart.js, Lightweight Charts |
| Backend | Node.js, Express.js |
| Programming Language | TypeScript, JavaScript |
| Database | MongoDB Atlas |
| ODM | Mongoose |
| Authentication | Email OTP, JWT |
| API Communication | REST API, Axios |
| Frontend Hosting | Vercel |
| Backend Hosting | Render |
| Version Control | Git and GitHub |
| CI/CD | GitHub Actions |

---

## 6. Project Structure

```text
NIVORA/
│
├── backend/
│   ├── src/
│   │   ├── config/
│   │   ├── modules/
│   │   │   ├── auth/
│   │   │   ├── users/
│   │   │   ├── instruments/
│   │   │   ├── market-indices/
│   │   │   ├── market-candles/
│   │   │   ├── market-simulation/
│   │   │   ├── watchlist/
│   │   │   ├── orders/
│   │   │   ├── trades/
│   │   │   ├── holdings/
│   │   │   ├── portfolio/
│   │   │   ├── practice-accounts/
│   │   │   └── ledger/
│   │   ├── routes/
│   │   ├── shared/
│   │   └── app.ts
│   └── package.json
│
├── frontend/
│   ├── public/
│   ├── src/
│   │   ├── Landing_page/
│   │   ├── api/
│   │   ├── components/
│   │   └── App.tsx
│   └── package.json
│
├── dashboard/
│   ├── public/
│   ├── src/
│   │   ├── api/
│   │   ├── components/
│   │   ├── context/
│   │   ├── data/
│   │   └── utils/
│   └── package.json
│
├── docs/
│   └── deployment/
│
├── scripts/
│
├── .github/
│
├── vercel.json
├── .gitignore
└── README.md
```

---

## 7. Security

NIVORA includes security measures to protect user accounts and application data:

- Passwordless email OTP verification.
- JWT-based authentication.
- Secure HttpOnly refresh cookies.
- CSRF protection for authenticated requests.
- Protected dashboard routes.
- API rate limiting.
- CORS origin restrictions.
- HTTP security headers using Helmet.
- Server-side validation of trading requests.
- User-level data isolation.

Sensitive environment variables and credentials must never be committed to GitHub.

---

## 8. Future Scope

Potential areas for future improvements include:

- Additional market instruments and simulation capabilities.
- Advanced portfolio analytics.
- More chart indicators and technical analysis tools.
- Enhanced trading reports and performance insights.
- Additional account and risk-management features.

---

## 9. License

This project is licensed under the ISC License.

Copyright (c) 2026 Atharv Harde.

---

### Disclaimer

NIVORA is an educational and simulated trading platform developed for learning and demonstration purposes.

All trades are virtual. The platform does not provide real brokerage services, execute orders on NSE or BSE, or handle actual deposits and withdrawals. Market data and price movements are simulated.
