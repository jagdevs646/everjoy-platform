import {choices,choice,choose} from './appearance';

export function ThemePicker(){
  return <label className="language-picker theme-choice">Theme
    <select defaultValue={choice()} onChange={e=>choose(e.target.value)}>
      {choices.map(v=><option key={v}>{v}</option>)}
    </select>
  </label>;
}
