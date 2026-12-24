import { LANGUAGES } from "@/lib/ai/languages";

export interface PatientDefaults {
  firstName?: string; lastName?: string; dateOfBirth?: string; gender?: string; phone?: string; email?: string;
  bloodGroup?: string; abhaId?: string; preferredLanguage?: string; noReminders?: boolean; addressLine?: string; city?: string; state?: string; postalCode?: string;
}

const Field = ({ name, label, d, ...rest }: { name: Exclude<keyof PatientDefaults, "noReminders">; label: string; d: PatientDefaults } & React.InputHTMLAttributes<HTMLInputElement>) => (
  <div>
    <label className="label" htmlFor={name}>{label}</label>
    <input id={name} name={name} defaultValue={d[name] ?? ""} className="field" {...rest} />
  </div>
);

/** Registration fields, shared by the new-patient form and the edit form. */
export function PatientFields({ d = {} }: { d?: PatientDefaults }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field d={d} name="firstName" label="First name" required autoComplete="off" />
      <Field d={d} name="lastName" label="Last name" required autoComplete="off" />
      <Field d={d} name="dateOfBirth" label="Date of birth" type="date" required />
      <div>
        <label className="label" htmlFor="gender">Sex</label>
        <select id="gender" name="gender" defaultValue={d.gender ?? "UNKNOWN"} className="field">
          <option value="FEMALE">Female</option><option value="MALE">Male</option><option value="OTHER">Other</option><option value="UNKNOWN">Not recorded</option>
        </select>
      </div>
      <Field d={d} name="phone" label="Mobile number" type="tel" placeholder="+91 98765 43210" />
      <Field d={d} name="email" label="Email (optional)" type="email" />
      <div>
        <label className="label" htmlFor="bloodGroup">Blood group</label>
        <select id="bloodGroup" name="bloodGroup" defaultValue={d.bloodGroup ?? ""} className="field">
          <option value="">Not known</option>
          {["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"].map((g) => <option key={g}>{g}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="preferredLanguage">Preferred language</label>
        <select id="preferredLanguage" name="preferredLanguage" defaultValue={d.preferredLanguage ?? "en"} className="field">
          {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </div>
      <Field d={d} name="abhaId" label="ABHA number (optional)" inputMode="numeric" placeholder="14 digits" />
      <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" name="noReminders" defaultChecked={d.noReminders} className="h-4 w-4" /> Asked not to be telephoned about appointments</label>
      <Field d={d} name="addressLine" label="Address" />
      <Field d={d} name="city" label="City" />
      <Field d={d} name="state" label="State" />
      <Field d={d} name="postalCode" label="PIN code" />
    </div>
  );
}
