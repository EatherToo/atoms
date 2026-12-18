import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';

const studio = process.env.STUDIO_ORIGIN ?? 'http://127.0.0.1:5173';
const preview = process.env.PREVIEW_ORIGIN ?? 'http://127.0.0.1:5191';
const browser = await chromium.launch({ channel: 'chrome', headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => console.error('studio page error', error.message));
  await page.goto(studio, { waitUntil: 'networkidle' });
  assert.equal(await page.evaluate(() => window.crossOriginIsolated), true);
  const ids = await page.evaluate(async () => {
    const { createProject } = await import('/src/store/projectStore.ts');
    const { loadProjectTemplate } = await import('/src/lib/project-template.ts');
    const { commitProjectSnapshot } = await import('/src/store/project-snapshot.ts');
    const result = {};
    for (const template of ['frontend', 'fullstack']) {
      const project = await createProject({ name: `Studio 真实预览 ${template}`, accent: '#6C5CE7' });
      const files = await loadProjectTemplate(template);
      await commitProjectSnapshot({ projectId: project.id, template, files, baseRevision: 0, label: 'Studio 冒烟' });
      result[template] = project.id;
    }
    return result;
  });
  for (const template of ['frontend', 'fullstack']) {
    await page.goto(`${studio}/p/${ids[template]}`, { waitUntil: 'domcontentloaded' });
    await page.locator('iframe[title^="Vivari 预览"]').waitFor({ timeout: 30_000 });
    let frame;
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      frame = page.frames().find(item => item.url().startsWith(`${preview}/preview/5173/`));
      if (frame) {
        try { await frame.locator('h1').waitFor({ timeout: 2_000 }); break; } catch {}
      }
      await page.waitForTimeout(500);
    }
    assert(frame, `${template}: 没有在 Studio 内加载 Vivari 预览`);
    await frame.getByRole('button', { name: '新建任务' }).click();
    const dialog = frame.getByRole('dialog');
    await dialog.getByLabel('任务名称').fill(`真实 Studio ${template}`);
    await dialog.getByRole('button', { name: '保存' }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
    await frame.getByText(`真实 Studio ${template}`, { exact: true }).waitFor();
    if (template === 'fullstack') {
      const health = await frame.evaluate(async () => (await fetch('/api/health')).json());
      assert.equal(health.ok, true);
    }
    console.log(`${template}: Studio → Vivari → 首屏 → 任务保存通过`);
  }
  console.log('STUDIO_VIVARI_E2E_OK');
} finally {
  await browser.close();
}
