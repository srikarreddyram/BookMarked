import { useParams } from "react-router-dom";
import { CoverRow } from "../components/book";
import { PageHeader } from "../components/ui";
import { useDbQuery } from "../lib/hooks";
import { subjectWorks } from "../lib/repo/catalogue";

export default function Subject() {
  const id = Number(useParams().id);
  const q = useDbQuery(["subject", id], () => subjectWorks(id, 120));
  return (
    <div className="fade-in">
      <PageHeader eyebrow="Subject" title={q.data?.name ?? " "} sub={q.data ? `${q.data.works.length >= 120 ? "Top 120" : q.data.works.length} works, most read first` : " "} />
      <CoverRow works={q.data?.works} />
    </div>
  );
}
