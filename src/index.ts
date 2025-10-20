interface Env {
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  ACCOUNT_NUMBERS: string;
}

interface DescoApiResponse {
  code: number;
  desc: string;
  data: {
    accountNo: string;
    meterNo: string;
    balance: number;
    currentMonthConsumption: number | null;
    readingTime: string;
  };
}

interface AccountBalance {
  accountNo: string;
  meterNo: string;
  balance: number;
  readingTime: string;
  error?: string;
}
async function fetchAccountBalance(
  accountNo: string,
  retries = 10,
  timeout = 10000
): Promise<AccountBalance> {
  const url = `https://prepaid.desco.org.bd/api/unified/customer/getBalance?accountNo=${accountNo}`;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/81.0.4044.96 YaBrowser/20.4.0.3443 Yowser/2.5 Safari/537.36)',
        },
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data: DescoApiResponse = await response.json();

      if (data.code !== 200 || !data.data) {
        throw new Error(`API Error: ${data.desc || 'Unknown error'}`);
      }

      return {
        accountNo: data.data.accountNo,
        meterNo: data.data.meterNo,
        balance: data.data.balance,
        readingTime: data.data.readingTime,
      };
    } catch (error) {
      console.error(
        `Attempt ${attempt}/${retries} failed for account ${accountNo}:`,
        error
      );

      if (attempt === retries) {
        return {
          accountNo,
          meterNo: 'N/A',
          balance: 0,
          readingTime: new Date().toISOString().split('T')[0],
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
  throw new Error('Unexpected error in fetchAccountBalance');
}
function parseAccountNumbers(accountNumbersStr: string): string[] {
  try {
    const parsed = JSON.parse(accountNumbersStr);
    if (Array.isArray(parsed)) {
      return parsed.map((num) => String(num).trim()).filter(Boolean);
    }
  } catch {
  }
  return accountNumbersStr
    .split(',')
    .map((num) => num.trim())
    .filter(Boolean);
}
function formatTelegramMessage(balances: AccountBalance[]): string {
  const now = new Date();
    const dhakaTz = 'Asia/Dhaka';
  const dateFormatter = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: dhakaTz,
  });
  
  const formattedDate = dateFormatter.format(now);

    let message = `⚡️ ~ DESCO BALANCE ~ ⚡️\n`;
    message += ` ⏰ ${formattedDate}\n\n`;

  for (const account of balances) {
    if (account.error) {
      message += `• Account ${account.accountNo} → ❌ Error: ${account.error}\n`;
    } else {
      message += `• Account ${account.accountNo} → ${account.balance.toFixed(2)} ৳\n`;
    }
  }
  const successfulAccounts = balances.filter((a) => !a.error);
  if (successfulAccounts.length > 0) {
    const totalBalance = successfulAccounts.reduce((sum, a) => sum + a.balance, 0);
    message += `\n💰 *Total Balance:* ${totalBalance.toFixed(2)} ৳`;
  }

  const failedAccounts = balances.filter((a) => a.error);
  if (failedAccounts.length > 0) {
    message += `\n\n⚠️ ${failedAccounts.length} account(s) failed to fetch`;
  }

  return message;
}

async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  message: string
): Promise<void> {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      chat_id: chatId,
      text: message,
      parse_mode: 'Markdown',
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Telegram API error: ${response.status} - ${errorText}`);
  }

  console.log('Telegram message sent successfully');
}
async function checkBalancesAndNotify(env: Env): Promise<Response> {
  try {
    console.log('Starting balance check...');
    const accountNumbers = parseAccountNumbers(env.ACCOUNT_NUMBERS);
    console.log(`Checking ${accountNumbers.length} account(s)...`);
    if (accountNumbers.length === 0) {
      throw new Error('No account numbers configured');
    }
    const balances = await Promise.all(
      accountNumbers.map((accountNo) => fetchAccountBalance(accountNo))
    );

    console.log('Balances fetched:', balances);
    const message = formatTelegramMessage(balances);
    await sendTelegramMessage(
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_CHAT_ID,
      message
    );

    return new Response(
      JSON.stringify({
        success: true,
        message: 'Balance check completed and notification sent',
        balances,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (error) {
    console.error('Error in checkBalancesAndNotify:', error);
    
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    
    return new Response(
      JSON.stringify({
        success: false,
        error: errorMessage,
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}
export default {
  async scheduled(
    event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    console.log('Cron trigger executed at:', new Date().toISOString());
    ctx.waitUntil(checkBalancesAndNotify(env));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/run') {
      console.log('Manual trigger via /run endpoint');
      return await checkBalancesAndNotify(env);
    }
    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response(
        JSON.stringify({
          status: 'healthy',
          service: 'DESCO Balance Notification Worker',
          timestamp: new Date().toISOString(),
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
    return new Response(
      JSON.stringify({
        error: 'Not Found',
        message: 'Available endpoints: / (health), /run (manual trigger)',
      }),
      {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  },
};