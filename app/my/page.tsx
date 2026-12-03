"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { CenterBox } from "@/components/Shell";

export default function MyDoors() {
  const [doors, setDoors] = useState<{ id: string; address: string; city: string | null; role: string }[] | null>(null);
  useEffect(() => {
    api<typeof doors>("doors").then((d) => {
      if (d && d.length === 1) window.location.replace(`/my/${d[0].id}`);
      else setDoors(d);
    });
  }, []);
  if (!doors) return null;
  return (
    <CenterBox title="Your properties" sub={doors.length ? "Choose one to open." : "Nothing is shared with you right now."}>
      <div className="cfiles" style={{ gridTemplateColumns: "1fr" }}>
        {doors.map((d) => <a key={d.id} className="cfile" href={`/my/${d.id}`} style={{ textDecoration: "none", minHeight: 0 }}><b>{d.address}</b><span>{d.city ?? ""}{d.role === "helper" ? " · helping" : ""}</span></a>)}
      </div>
    </CenterBox>
  );
}
