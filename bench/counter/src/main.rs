//! Each line is a request to DeepSeek's Messages endpoint. No model or account needed.
use deepseek_recipe::anthropic::MessagesRequest;
use deepseek_recipe::request::{ConversionOptions, ProtocolRequest};
use deepseek_recipe_encoding::v4::{dsv4::DeepseekV4Encoding, dsv41::DeepseekV41Encoding};
use deepseek_recipe_encoding::{PromptEncoding, PromptTokenizer};
use serde_json::{Value, json};
use std::{env, io, path::PathBuf};
use tokenizers::Tokenizer;

fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let dir = PathBuf::from(env::args_os().nth(1).ok_or("missing tokenizer directory")?);
    let load = |file| Tokenizer::from_file(dir.join(file)).map(|t| PromptTokenizer::new(&t));
    let flash = DeepseekV41Encoding::new().with_tokenizer(load("v41.json")?);
    let pro = DeepseekV4Encoding::new().with_tokenizer(load("v4.json")?);
    for line in io::stdin().lines() {
        let mut body: Value = serde_json::from_str(&line?)?;
        let is_flash = match body["model"].as_str() {
            Some("deepseek-flash") => true,
            Some("deepseek-v4-pro") => false,
            _ => return Err("unknown model".into()),
        };
        body["model"] = if is_flash {
            json!("DeepSeek-V4.1-Flash")
        } else {
            json!("DeepSeek-V4-Pro")
        };
        let request: MessagesRequest = serde_json::from_value(body)?;
        let input = request.convert(ConversionOptions::default())?.conversation;
        let ids = if is_flash {
            flash.encode(&input)?
        } else {
            pro.encode(&input)?
        };
        println!("{}", ids.len());
    }
    Ok(())
}
