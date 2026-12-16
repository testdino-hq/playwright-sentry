const TAX_RATES = {
  US: { rate: 0.07, label: 'Sales tax' },
  DE: { rate: 0.19, label: 'VAT' },
};

export function calculateTax(subtotal, country) {
  const { rate, label } = TAX_RATES[country];
  return { label, amount: Math.round(subtotal * rate * 100) / 100 };
}
