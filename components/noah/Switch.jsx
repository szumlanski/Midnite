// Toggle (role="switch"). Controlled. Always give it a label via aria-label or aria-labelledby.
export function Switch({ checked, onChange, label, disabled = false, id }) {
  return <button type="button" role="switch" id={id} aria-checked={Boolean(checked)} aria-label={label} disabled={disabled} className="nz-switch" onClick={() => onChange(!checked)} />;
}
