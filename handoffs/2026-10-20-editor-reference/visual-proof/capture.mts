import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
const output = '/tmp/ripple-editor-reference-20261020';
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const proof: unknown[] = [];
try {
  for (const [label, width, height] of [['desktop',1440,1000],['mobile',390,844]] as const) {
    for (const blank of [false,true]) {
      for (const hasReference of [false,true]) {
        const page = await browser.newPage({ viewport: {width,height}, timezoneId: 'America/Los_Angeles' });
        const errors: string[] = [];
        page.on('pageerror',error => { errors.push(error.message); console.log('UI error:',error.message); });
        await page.goto(`${process.env.QA_ORIGIN}/review/harness/editor-reference?reference=${hasReference?'yes':'no'}&blank=${blank?'yes':'no'}`,{waitUntil:'networkidle'});
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        const button = page.getByTestId('send-clips-to-editor');
        try { await button.waitFor({state:'visible',timeout:15000}); }
        catch (error) { await page.screenshot({path:`${output}/failed.png`}); writeFileSync(`${output}/failed.txt`,await page.locator('body').innerText()); throw error; }
        await page.getByText('raw-clip.mp4',{exact:true}).waitFor();
        await button.scrollIntoViewIfNeeded();
        const disabled = await button.isDisabled();
        const notice = await page.getByTestId('raw-clips-area').innerText();
        const key = `${label}-${blank?'draft':'existing'}-${hasReference?'reference':'missing'}`;
        await page.screenshot({path:`${output}/${key}.png`});
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        await page.getByTestId('send-clips-editor-picker').selectOption({label:'Ripple editors'});
        const poolDisabled = await button.isDisabled();
        const poolLabel = await button.innerText();
        proof.push({key,disabled,poolDisabled,poolLabel,overflow,notice,errors});
        if (process.env.EDITOR_REFERENCE_ASSERT === '1') {
          if (disabled !== !hasReference || poolDisabled !== !hasReference) throw new Error(`${key}: unexpected disabled=${disabled}, pool=${poolDisabled}`);
          if (!hasReference && !/reference video/i.test(notice)) throw new Error(`${key}: missing visible reason`);
          if (overflow || errors.length) throw new Error(`${key}: UI errors ${JSON.stringify({overflow,errors})}`);
        }
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
  writeFileSync(`${output}/proof.json`,JSON.stringify(proof,null,2));
}
console.log(JSON.stringify(proof));
