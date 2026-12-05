let timer = null;

export function toast(message, kind = "info") {
	const element = document.getElementById("toast");
	element.textContent = message;
	element.className = `toast ${kind}`;
	element.hidden = false;
	if (timer) clearTimeout(timer);
	timer = setTimeout(() => {
		element.hidden = true;
	}, 4200);
}
