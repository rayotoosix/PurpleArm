const form = document.getElementById('orderForm');
const statusMsg = document.getElementById('statusMsg');
const submitBtn = document.getElementById('submitBtn');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  submitBtn.disabled = true;
  statusMsg.textContent = 'Submitting...';

  const data = Object.fromEntries(new FormData(form).entries());

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const out = await res.json();

    if (!res.ok || !out.ok) {
      throw new Error(out.message || 'Failed to submit order');
    }

    statusMsg.textContent = `Order placed: ${out.orderId}`;
    form.reset();
  } catch (err) {
    statusMsg.textContent = err.message;
  } finally {
    submitBtn.disabled = false;
  }
});
