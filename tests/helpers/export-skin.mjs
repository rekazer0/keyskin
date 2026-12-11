/** 分享页面中选择格式并执行导出。 */
export async function exportSkin(page, target) {
  const desktop = page.locator('#workspace-export')
  if (await desktop.isVisible()) await desktop.click()
  else await page.locator('#mobile-export-open').evaluate(button => button.click())
  await target.check()
  await page.locator('#share-dialog #share-export').click()
}
