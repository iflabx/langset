import { useState, type FormEvent } from "react";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function ScoreRuleValues() {
  const [project, setProject] = useState("");
  const [judge, setJudge] = useState("");
  const [values, setValues] = useState<{ environment: string; marker: string }>();
  function generate(event: FormEvent) {
    event.preventDefault();
    const hash = (id: string) => bytesToHex(sha256(utf8ToBytes(id.trim())));
    if (project.trim() && judge.trim())
      setValues({
        environment: "langset-scoring-" + hash(project).slice(0, 20),
        marker: "|" + hash(judge) + "|",
      });
  }
  return (
    <form onSubmit={generate} className="help-calculator">
      <label>
        LangSet 项目 ID
        <Input
          value={project}
          required
          maxLength={200}
          autoComplete="off"
          placeholder="项目地址中 projects/ 后的 ID"
          onChange={(e) => {
            setProject(e.target.value);
            setValues(undefined);
          }}
        />
      </label>
      <label>
        Langfuse 评分器 ID
        <Input
          value={judge}
          required
          maxLength={200}
          autoComplete="off"
          placeholder="评估器目录返回的稳定 ID"
          onChange={(e) => {
            setJudge(e.target.value);
            setValues(undefined);
          }}
        />
      </label>
      <Button type="submit" size="sm" disabled={!project.trim() || !judge.trim()}>
        生成填写值
      </Button>
      <div aria-live="polite">
        {values && (
          <dl>
            <dt>Environment</dt>
            <dd>
              <code>{values.environment}</code>
            </dd>
            <dt>Metadata 标记</dt>
            <dd>
              <code>{values.marker}</code>
            </dd>
          </dl>
        )}
      </div>
    </form>
  );
}
