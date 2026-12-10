export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  /** 空值占位选项(value="") */
  placeholder?: string;
}

/** 下拉选择:原生 select(表单控件沿用全局 .input 基类)。 */
export default function Select({ value, onChange, options, placeholder }: SelectProps) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {placeholder != null && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
