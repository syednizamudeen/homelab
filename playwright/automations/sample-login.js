// Test script: logs in to a public practice site and returns its product list.
// Optional input from n8n: {"limit": 3}
module.exports = async ({ page, input }) => {
  await page.goto('https://www.saucedemo.com/');

  // Public test login, shown on the site itself. Real logins belong in .env (see README).
  await page.getByPlaceholder('Username').fill('standard_user');
  await page.getByPlaceholder('Password').fill('secret_sauce');
  await page.getByRole('button', { name: 'Login' }).click();

  // Wait for the list to appear. Reading it too early returns nothing.
  await page.locator('.inventory_item').first().waitFor();

  const products = await page.locator('.inventory_item').evaluateAll((items) =>
    items.map((item) => ({
      name: item.querySelector('.inventory_item_name').textContent,
      description: item.querySelector('.inventory_item_desc').textContent,
      price: item.querySelector('.inventory_item_price').textContent,
    })),
  );

  return products.slice(0, input.limit);
};
